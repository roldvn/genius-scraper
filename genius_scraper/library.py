import difflib
import json
import os
import re
import shutil
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable

from genius_scraper.client import (
    CONTENT_TYPE_EXT,
    download_image,
    fetch_html,
    search_genius,
    try_urls_with_match,
)
from genius_scraper.covers import resolve_best_cover_url
from genius_scraper.parser import (
    parse_album_page,
    parse_html_to_lyrics,
    parse_lyrics_to_lines,
    parse_song_page,
)
from genius_scraper.sync import build_line_word_timings, sync_item_all, sync_item_track
from genius_scraper.utils import (
    build_genius_album_urls,
    build_genius_urls,
    make_item_id,
    sanitize_name,
)

BASE_DIR = Path(__file__).resolve().parent.parent
LIBRARY_DIR = BASE_DIR / "library"
ITEMS_DIR = LIBRARY_DIR / "items"

LEGACY_CACHE_PATH = BASE_DIR / "angel_mercado_lyrics.json"
LEGACY_AUDIO_DIR = BASE_DIR / "audio"
LEGACY_SYNC_CACHE_DIR = BASE_DIR / "sync_cache"
LEGACY_ALBUM_URL = "https://genius.com/albums/Diego-900/Angel-mercado"

ITEM_ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]*$")
ProgressCallback = Callable[[str, str, int, int], None]


def _now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def validate_item_id(item_id: str) -> str:
    if not item_id or not ITEM_ID_RE.match(item_id):
        raise ValueError(f"ID de ítem inválido: {item_id!r}")
    return item_id


def get_item_dir(item_id: str) -> Path:
    validate_item_id(item_id)
    return ITEMS_DIR / item_id


def resolve_media_path(item_id: str, rel_path: str) -> Path | None:
    """Resuelve una ruta multimedia dentro de library/items/<item_id>/ de forma segura."""
    try:
        item_dir = get_item_dir(item_id).resolve()
    except ValueError:
        return None
    if not rel_path or rel_path.startswith("/") or "\\" in rel_path:
        return None
    target = (item_dir / rel_path).resolve()
    try:
        target.relative_to(item_dir)
    except ValueError:
        return None
    if not target.is_file():
        return None
    return target


def is_track_synced(track: dict) -> bool:
    return bool(
        track.get("audio")
        and any(isinstance(line.get("start"), (int, float)) for line in track.get("lines", []))
    )


def _cover_src(item_id: str, cover_filename: str | None) -> str | None:
    if not cover_filename:
        return None
    resolved = resolve_media_path(item_id, cover_filename)
    if resolved is None:
        return None
    try:
        mtime = int(resolved.stat().st_mtime)
        return f"/media/{item_id}/{cover_filename}?v={mtime}"
    except OSError:
        return f"/media/{item_id}/{cover_filename}"


def _strip_timestamps(lines: list[dict]) -> list[dict]:
    return [
        {
            "text": line.get("text", ""),
            "section": line.get("section"),
            "sectionStart": bool(line.get("sectionStart")),
        }
        for line in (lines or [])
    ]


def lines_to_raw_text(lines: list[dict]) -> str:
    """Convierte versos estructurados a texto editable con encabezados [Sección]."""
    if not lines:
        return ""
    out: list[str] = []
    active_section: str | None = None
    for idx, line in enumerate(lines):
        sec = line.get("section")
        sec_start = bool(line.get("sectionStart"))
        if sec and (sec_start or (idx == 0 and sec != active_section) or sec != active_section):
            if out:
                out.append("")
            out.append(f"[{sec}]")
            active_section = sec
        elif sec is None and active_section is not None:
            if out:
                out.append("")
            active_section = None
        out.append(line.get("text", ""))
    return "\n".join(out).strip()


def _is_track_edited(track: dict) -> bool:
    genius_lines = track.get("geniusLines")
    if not isinstance(genius_lines, list) or not track.get("geniusUrl"):
        return False
    return lines_to_raw_text(track.get("lines") or []) != lines_to_raw_text(genius_lines)


def serialize_item_summary(item: dict) -> dict:
    item_id = item["id"]
    tracks = item.get("tracks") or []
    synced_count = sum(1 for t in tracks if is_track_synced(t))
    total_lines = sum(len(t.get("lines") or []) for t in tracks)
    return {
        "id": item_id,
        "type": item.get("type", "album"),
        "artist": item.get("artist", ""),
        "title": item.get("title", ""),
        "year": item.get("year"),
        "geniusUrl": item.get("geniusUrl"),
        "coverSrc": _cover_src(item_id, item.get("cover")),
        "trackCount": len(tracks),
        "syncedTrackCount": synced_count,
        "totalLines": total_lines,
        "createdAt": item.get("createdAt"),
    }


def serialize_item_detail(item: dict) -> dict:
    item_id = item["id"]
    tracks_out: list[dict] = []
    for t in item.get("tracks") or []:
        audio_rel = t.get("audio")
        audio_valid = bool(audio_rel and resolve_media_path(item_id, audio_rel))
        lines = t.get("lines") or []
        tracks_out.append(
            {
                **t,
                "rawText": lines_to_raw_text(lines),
                "lyricsEdited": _is_track_edited(t),
                "hasGeniusSnapshot": isinstance(t.get("geniusLines"), list) and bool(t.get("geniusUrl")),
                "audioSrc": f"/media/{item_id}/{audio_rel}" if audio_valid else None,
                "synced": is_track_synced(t) and audio_valid,
            }
        )
    return {
        **serialize_item_summary(item),
        "cover": item.get("cover"),
        "coverUrl": item.get("coverUrl"),
        "tracks": tracks_out,
    }


def get_raw_item(item_id: str) -> dict | None:
    try:
        meta_path = get_item_dir(item_id) / "meta.json"
    except ValueError:
        return None
    if not meta_path.is_file():
        return None
    return json.loads(meta_path.read_text(encoding="utf-8"))


def get_item(item_id: str) -> dict | None:
    raw = get_raw_item(item_id)
    if raw is None:
        return None
    return serialize_item_detail(raw)


def save_item(item: dict) -> Path:
    item_id = validate_item_id(item["id"])
    item_dir = get_item_dir(item_id)
    item_dir.mkdir(parents=True, exist_ok=True)
    meta_path = item_dir / "meta.json"
    tmp_path = item_dir / "meta.json.tmp"
    tmp_path.write_text(json.dumps(item, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp_path, meta_path)
    return meta_path


def list_items() -> list[dict]:
    if not ITEMS_DIR.exists():
        return []
    summaries: list[dict] = []
    for entry in ITEMS_DIR.iterdir():
        if not entry.is_dir():
            continue
        meta_path = entry / "meta.json"
        if not meta_path.is_file():
            continue
        try:
            raw = json.loads(meta_path.read_text(encoding="utf-8"))
            summaries.append(serialize_item_summary(raw))
        except (ValueError, KeyError):
            continue
    summaries.sort(key=lambda x: x.get("createdAt") or "", reverse=True)
    return summaries


def delete_item(item_id: str) -> bool:
    try:
        item_dir = get_item_dir(item_id)
    except ValueError:
        return False
    if not item_dir.exists():
        return False
    shutil.rmtree(item_dir)
    return True


def _pick_best_search_hit(hits: list[dict], artist: str | None, title: str | None) -> dict | None:
    if not hits:
        return None
    a_key = sanitize_name(artist or "")
    t_key = sanitize_name(title or "")
    best_hit = hits[0]
    best_score = -1
    for hit in hits:
        score = 0
        ha = sanitize_name(hit.get("artist") or "")
        ht = sanitize_name(hit.get("title") or "")
        if a_key and (a_key in ha or ha in a_key):
            score += 2
        if t_key and (t_key in ht or ht in t_key):
            score += 3
        if score > best_score:
            best_score = score
            best_hit = hit
    return best_hit


def _resolve_album_page(url: str | None, artist: str | None, title: str | None) -> tuple[str, str, dict | None]:
    search_hit: dict | None = None
    if url:
        html = fetch_html(url)
        if not html:
            raise ValueError(f"No se pudo descargar la página del álbum en Genius: {url}")
        return html, url, None

    query = " ".join(p for p in (artist, title) if p).strip()
    if not query:
        raise ValueError("Debes indicar una URL de Genius o el artista y título del álbum.")

    hits = search_genius(query, kind="album", limit=6)
    search_hit = _pick_best_search_hit(hits, artist, title)
    if search_hit and search_hit.get("url"):
        html = fetch_html(search_hit["url"])
        if html:
            return html, search_hit["url"], search_hit

    if artist and title:
        candidates = build_genius_album_urls(artist, title)
        html, matched_url = try_urls_with_match(candidates)
        if html:
            return html, matched_url, search_hit

    raise ValueError(f"No se encontró el álbum en Genius para '{query}'.")


def _download_best_cover(
    artist: str,
    title: str,
    kind: str,
    genius_cover_url: str | None,
    item_dir: Path,
    existing_cover: str | None = None,
) -> tuple[str | None, str | None]:
    """Resuelve y descarga la carátula en máxima calidad (Spotify/Deezer -> Genius)."""
    preferred_url = resolve_best_cover_url(
        artist,
        title,
        kind=kind,
        genius_cover_url=genius_cover_url,
    )
    if preferred_url:
        filename = download_image(preferred_url, item_dir, stem="cover")
        if filename:
            return filename, preferred_url

    if genius_cover_url and genius_cover_url != preferred_url:
        filename = download_image(genius_cover_url, item_dir, stem="cover")
        if filename:
            return filename, genius_cover_url

    return existing_cover, preferred_url or genius_cover_url


def add_album(
    url: str | None = None,
    artist: str | None = None,
    title: str | None = None,
    sync_audio: bool = False,
    progress_cb: ProgressCallback | None = None,
) -> dict:
    """Importa un álbum completo desde Genius (portada, tracklist y letras) y opcionalmente sincroniza audio."""
    if progress_cb:
        progress_cb("resolving", "Buscando álbum en Genius...", 0, 1)

    html, resolved_url, hit = _resolve_album_page(url, artist, title)
    parsed = parse_album_page(html, resolved_url)

    final_artist = (parsed.get("artist") or (hit or {}).get("artist") or artist or "Desconocido").strip()
    final_title = (parsed.get("title") or (hit or {}).get("title") or title or "Álbum").strip()
    year = parsed.get("year") or (hit or {}).get("year")
    genius_cover_url = parsed.get("coverUrl") or (hit or {}).get("coverUrl")
    raw_tracks = parsed.get("tracks") or []

    if not raw_tracks:
        raise ValueError(f"No se encontraron pistas en la página del álbum: {resolved_url}")

    item_id = make_item_id(final_artist, final_title)
    item_dir = get_item_dir(item_id)
    existing = get_raw_item(item_id)

    if progress_cb:
        progress_cb("cover", f"Descargando portada de {final_title}...", 0, len(raw_tracks))

    cover_filename, cover_url = _download_best_cover(
        final_artist,
        final_title,
        "album",
        genius_cover_url,
        item_dir,
        existing_cover=existing.get("cover") if existing else None,
    )

    existing_by_num = {t.get("number"): t for t in (existing or {}).get("tracks", [])}

    tracks_data: list[dict] = []
    total = len(raw_tracks)
    for idx, t_info in enumerate(raw_tracks, start=1):
        t_title = t_info["title"]
        t_url = t_info.get("geniusUrl")
        if progress_cb:
            progress_cb("scraping", f"{idx}/{total} · {t_title}", idx, total)

        t_html = fetch_html(t_url) if t_url else ""
        raw_lyrics = parse_html_to_lyrics(t_html) if t_html else ""
        if not raw_lyrics or raw_lyrics.startswith("Error:"):
            fallback_html, fallback_url = try_urls_with_match(build_genius_urls(final_artist, t_title))
            if fallback_html:
                raw_lyrics = parse_html_to_lyrics(fallback_html)
                t_url = fallback_url

        lines = parse_lyrics_to_lines(raw_lyrics)
        prev_t = existing_by_num.get(idx)
        track_entry: dict = {
            "number": idx,
            "title": t_title,
            "geniusUrl": t_url,
            "lines": lines,
            "geniusLines": _strip_timestamps(lines),
        }
        # Conservar audio previo si ya estaba descargado para la misma pista
        if prev_t and prev_t.get("audio") and resolve_media_path(item_id, prev_t["audio"]):
            track_entry["audio"] = prev_t["audio"]
            if prev_t.get("duration"):
                track_entry["duration"] = prev_t["duration"]
        tracks_data.append(track_entry)

    item = {
        "id": item_id,
        "type": "album",
        "artist": final_artist,
        "title": final_title,
        "year": year,
        "geniusUrl": resolved_url,
        "cover": cover_filename,
        "coverUrl": cover_url,
        "createdAt": (existing or {}).get("createdAt") or _now_iso(),
        "tracks": tracks_data,
    }
    save_item(item)

    if sync_audio:
        sync_item_all(item_id, progress_cb=progress_cb)

    return get_item(item_id)


def _resolve_song_page(url: str | None, artist: str | None, title: str | None) -> tuple[str, str, dict | None]:
    search_hit: dict | None = None
    if url:
        html = fetch_html(url)
        if not html:
            raise ValueError(f"No se pudo descargar la canción en Genius: {url}")
        return html, url, None

    query = " ".join(p for p in (artist, title) if p).strip()
    if not query:
        raise ValueError("Debes indicar una URL de Genius o el artista y título de la canción.")

    hits = search_genius(query, kind="song", limit=6)
    search_hit = _pick_best_search_hit(hits, artist, title)
    if search_hit and search_hit.get("url"):
        html = fetch_html(search_hit["url"])
        if html:
            return html, search_hit["url"], search_hit

    if artist and title:
        html, matched_url = try_urls_with_match(build_genius_urls(artist, title))
        if html:
            return html, matched_url, search_hit

    raise ValueError(f"No se encontró la canción en Genius para '{query}'.")


def add_song(
    url: str | None = None,
    artist: str | None = None,
    title: str | None = None,
    youtube_url: str | None = None,
    sync_audio: bool = False,
    progress_cb: ProgressCallback | None = None,
) -> dict:
    """Importa una canción suelta desde Genius (portada y letra) y opcionalmente sincroniza audio."""
    if progress_cb:
        progress_cb("resolving", "Buscando canción en Genius...", 0, 1)

    html, resolved_url, hit = _resolve_song_page(url, artist, title)
    parsed = parse_song_page(html, resolved_url)

    final_artist = (parsed.get("artist") or (hit or {}).get("artist") or artist or "Desconocido").strip()
    final_title = (parsed.get("title") or (hit or {}).get("title") or title or "Canción").strip()
    year = parsed.get("year") or (hit or {}).get("year")
    genius_cover_url = parsed.get("coverUrl") or (hit or {}).get("coverUrl")
    lines = parsed.get("lines") or []

    if not lines:
        raise ValueError(f"No se pudo extraer la letra de: {resolved_url}")

    item_id = make_item_id(final_artist, final_title)
    item_dir = get_item_dir(item_id)
    existing = get_raw_item(item_id)

    if progress_cb:
        progress_cb("cover", f"Descargando portada de {final_title}...", 1, 1)

    cover_filename, cover_url = _download_best_cover(
        final_artist,
        final_title,
        "song",
        genius_cover_url,
        item_dir,
        existing_cover=existing.get("cover") if existing else None,
    )

    item = {
        "id": item_id,
        "type": "song",
        "artist": final_artist,
        "title": final_title,
        "year": year,
        "geniusUrl": resolved_url,
        "cover": cover_filename,
        "coverUrl": cover_url,
        "createdAt": (existing or {}).get("createdAt") or _now_iso(),
        "tracks": [
            {
                "number": 1,
                "title": final_title,
                "geniusUrl": resolved_url,
                "lines": lines,
                "geniusLines": _strip_timestamps(lines),
            }
        ],
    }
    save_item(item)

    if sync_audio:
        sync_item_track(
            item_id=item_id,
            track_number=1,
            explicit_url=youtube_url or None,
            progress_cb=progress_cb,
            step_idx=1,
            step_total=1,
        )

    return get_item(item_id)


def migrate_legacy_angel_mercado(fetch_cover: bool = True) -> dict | None:
    """Migra angel_mercado_lyrics.json, audio/ y sync_cache/ a library/items/diego-900--angel-mercado/."""
    item_id = "diego-900--angel-mercado"
    item_dir = get_item_dir(item_id)
    meta_path = item_dir / "meta.json"

    if meta_path.is_file():
        return get_item(item_id)

    if not LEGACY_CACHE_PATH.is_file():
        return None

    legacy = json.loads(LEGACY_CACHE_PATH.read_text(encoding="utf-8"))
    artist = legacy.get("artist") or "Diego 900"
    title = legacy.get("album") or "Ángel Mercado"

    item_dir.mkdir(parents=True, exist_ok=True)
    new_audio_dir = item_dir / "audio"
    new_sync_dir = item_dir / "sync_cache"
    new_audio_dir.mkdir(parents=True, exist_ok=True)
    new_sync_dir.mkdir(parents=True, exist_ok=True)

    if LEGACY_AUDIO_DIR.is_dir():
        for mp3 in LEGACY_AUDIO_DIR.iterdir():
            if mp3.is_file():
                dest = new_audio_dir / mp3.name
                if not dest.exists():
                    shutil.move(str(mp3), str(dest))

    if LEGACY_SYNC_CACHE_DIR.is_dir():
        for cached in LEGACY_SYNC_CACHE_DIR.iterdir():
            if cached.is_file():
                dest = new_sync_dir / cached.name
                if not dest.exists():
                    shutil.move(str(cached), str(dest))

    cover_filename: str | None = None
    cover_url: str | None = None
    year: str | None = None
    track_urls: dict[str, str] = {}

    if fetch_cover:
        html = fetch_html(LEGACY_ALBUM_URL)
        if html:
            parsed = parse_album_page(html, LEGACY_ALBUM_URL)
            year = parsed.get("year")
            cover_url = parsed.get("coverUrl")
            if cover_url:
                cover_filename = download_image(cover_url, item_dir, stem="cover")
            for pt in parsed.get("tracks") or []:
                track_urls[sanitize_name(pt["title"])] = pt["geniusUrl"]

    tracks_out: list[dict] = []
    for t in legacy.get("tracks") or []:
        t_copy = dict(t)
        key = sanitize_name(t_copy.get("title") or "")
        if key in track_urls and not t_copy.get("geniusUrl"):
            t_copy["geniusUrl"] = track_urls[key]
        tracks_out.append(t_copy)

    item = {
        "id": item_id,
        "type": "album",
        "artist": artist,
        "title": title,
        "year": year,
        "geniusUrl": LEGACY_ALBUM_URL,
        "cover": cover_filename,
        "coverUrl": cover_url,
        "createdAt": _now_iso(),
        "tracks": tracks_out,
    }
    save_item(item)
    return get_item(item_id)


# --- Edición de ítems, carátulas propias y comparador con Genius ---

MAX_COVER_BYTES = 15 * 1024 * 1024


def preserve_timestamps_on_edit(old_lines: list[dict], new_lines: list[dict]) -> list[dict]:
    """Conserva o interpola marcas de tiempo al editar versos sin romper la sincronización."""
    out = _strip_timestamps(new_lines)
    if not out:
        return out
    if not old_lines or not any(isinstance(l.get("start"), (int, float)) for l in old_lines):
        return out

    old_keys = [re.sub(r"\s+", " ", (l.get("text") or "").strip().lower()) for l in old_lines]
    new_keys = [re.sub(r"\s+", " ", (l.get("text") or "").strip().lower()) for l in out]
    sm = difflib.SequenceMatcher(None, old_keys, new_keys, autojunk=False)

    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag == "equal":
            for offset in range(i2 - i1):
                src = old_lines[i1 + offset]
                dst = out[j1 + offset]
                if isinstance(src.get("start"), (int, float)):
                    dst["start"] = src["start"]
                if isinstance(src.get("end"), (int, float)):
                    dst["end"] = src["end"]
                if isinstance(src.get("confidence"), (int, float)):
                    dst["confidence"] = src["confidence"]
                if isinstance(src.get("words"), list):
                    dst["words"] = src["words"]
        elif tag == "replace":
            old_span = [l for l in old_lines[i1:i2] if isinstance(l.get("start"), (int, float))]
            new_cnt = j2 - j1
            if old_span and len(old_span) == new_cnt:
                for offset in range(new_cnt):
                    src = old_span[offset]
                    dst = out[j1 + offset]
                    dst["start"] = src["start"]
                    if isinstance(src.get("end"), (int, float)):
                        dst["end"] = src["end"]
                    dst["confidence"] = src.get("confidence", 1.0)
                    if isinstance(src.get("words"), list):
                        dst["words"] = src["words"]
            elif old_span and new_cnt > 0:
                t_start = float(old_span[0]["start"])
                t_end = float(old_span[-1].get("end") or old_span[-1]["start"] + 1.5)
                step = max(0.25, (t_end - t_start) / new_cnt)
                for offset in range(new_cnt):
                    s = t_start + offset * step
                    out[j1 + offset]["start"] = round(s, 3)
                    out[j1 + offset]["end"] = round(s + step * 0.9, 3)
                    out[j1 + offset]["confidence"] = 0.5

    # Interpolar versos nuevos insertados entre vecinos con tiempo
    n = len(out)
    timed_indices = [idx for idx, l in enumerate(out) if isinstance(l.get("start"), (int, float))]
    if timed_indices:
        idx = 0
        while idx < n:
            if isinstance(out[idx].get("start"), (int, float)):
                idx += 1
                continue
            run_start = idx
            while idx < n and not isinstance(out[idx].get("start"), (int, float)):
                idx += 1
            run_end = idx - 1
            run_len = run_end - run_start + 1

            prev_t_idx = max((k for k in timed_indices if k < run_start), default=None)
            next_t_idx = min((k for k in timed_indices if k > run_end), default=None)

            if prev_t_idx is not None and next_t_idx is not None:
                t0 = float(out[prev_t_idx].get("end") or out[prev_t_idx]["start"])
                t1 = float(out[next_t_idx]["start"])
                if t1 <= t0 + 0.1 * run_len:
                    t0 = float(out[prev_t_idx]["start"])
                span = max(0.2 * run_len, t1 - t0)
                step = span / run_len
                for k in range(run_len):
                    s = t0 + k * step
                    out[run_start + k]["start"] = round(s, 3)
                    out[run_start + k]["end"] = round(s + step * 0.9, 3)
                    out[run_start + k]["confidence"] = 0.0
            elif prev_t_idx is not None:
                t0 = float(out[prev_t_idx].get("end") or float(out[prev_t_idx]["start"]) + 1.5)
                for k in range(run_len):
                    s = t0 + k * 1.5
                    out[run_start + k]["start"] = round(s, 3)
                    out[run_start + k]["end"] = round(s + 1.3, 3)
                    out[run_start + k]["confidence"] = 0.0
            elif next_t_idx is not None:
                t1 = float(out[next_t_idx]["start"])
                t0 = max(0.0, t1 - run_len * 1.5)
                step = max(0.2, (t1 - t0) / run_len)
                for k in range(run_len):
                    s = t0 + k * step
                    out[run_start + k]["start"] = round(s, 3)
                    out[run_start + k]["end"] = round(s + step * 0.9, 3)
                    out[run_start + k]["confidence"] = 0.0

        # Garantizar orden estrictamente creciente en los inicios
        for k in range(1, n):
            prev_s = float(out[k - 1]["start"])
            cur_s = float(out[k]["start"])
            if cur_s < prev_s + 0.12:
                out[k]["start"] = round(prev_s + 0.12, 3)
                if float(out[k].get("end") or 0) <= out[k]["start"]:
                    out[k]["end"] = round(out[k]["start"] + 0.3, 3)

    for line in out:
        if line.get("words"):
            continue
        if isinstance(line.get("start"), (int, float)) and isinstance(line.get("end"), (int, float)):
            line["words"] = build_line_word_timings(
                line.get("text", ""), float(line["start"]), float(line["end"])
            )

    return out


def compute_lyrics_diff(local_lines: list[dict], genius_lines: list[dict]) -> dict:
    """Genera un diff estructurado lado a lado agrupado por bloques comparables."""
    left_arr = lines_to_raw_text(local_lines).splitlines()
    right_arr = lines_to_raw_text(genius_lines).splitlines()
    sm = difflib.SequenceMatcher(None, left_arr, right_arr, autojunk=False)

    stats = {"equal": 0, "changed": 0, "added": 0, "removed": 0}
    blocks: list[dict] = []
    block_id = 0

    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        rows: list[dict] = []
        if tag == "equal":
            stats["equal"] += i2 - i1
            for off in range(i2 - i1):
                rows.append(
                    {
                        "type": "equal",
                        "left": left_arr[i1 + off],
                        "right": right_arr[j1 + off],
                        "leftNum": i1 + off + 1,
                        "rightNum": j1 + off + 1,
                    }
                )
            blocks.append(
                {
                    "id": block_id,
                    "type": "equal",
                    "rows": rows,
                    "leftStart": i1,
                    "leftEnd": i2,
                    "rightStart": j1,
                    "rightEnd": j2,
                    "leftText": "\n".join(left_arr[i1:i2]),
                    "rightText": "\n".join(right_arr[j1:j2]),
                }
            )
            block_id += 1
            continue

        if tag == "replace":
            l_len = i2 - i1
            r_len = j2 - j1
            paired = min(l_len, r_len)
            stats["changed"] += paired
            if l_len > paired:
                stats["removed"] += l_len - paired
            if r_len > paired:
                stats["added"] += r_len - paired
            for off in range(max(l_len, r_len)):
                has_l = off < l_len
                has_r = off < r_len
                row_type = "replace" if (has_l and has_r) else ("delete" if has_l else "insert")
                rows.append(
                    {
                        "type": row_type,
                        "left": left_arr[i1 + off] if has_l else None,
                        "right": right_arr[j1 + off] if has_r else None,
                        "leftNum": (i1 + off + 1) if has_l else None,
                        "rightNum": (j1 + off + 1) if has_r else None,
                    }
                )
        elif tag == "delete":
            stats["removed"] += i2 - i1
            for off in range(i2 - i1):
                rows.append(
                    {
                        "type": "delete",
                        "left": left_arr[i1 + off],
                        "right": None,
                        "leftNum": i1 + off + 1,
                        "rightNum": None,
                    }
                )
        elif tag == "insert":
            stats["added"] += j2 - j1
            for off in range(j2 - j1):
                rows.append(
                    {
                        "type": "insert",
                        "left": None,
                        "right": right_arr[j1 + off],
                        "leftNum": None,
                        "rightNum": j1 + off + 1,
                    }
                )

        blocks.append(
            {
                "id": block_id,
                "type": "diff",
                "rows": rows,
                "leftStart": i1,
                "leftEnd": i2,
                "rightStart": j1,
                "rightEnd": j2,
                "leftText": "\n".join(left_arr[i1:i2]),
                "rightText": "\n".join(right_arr[j1:j2]),
            }
        )
        block_id += 1

    identical = left_arr == right_arr
    return {
        "identical": identical,
        "stats": stats,
        "blocks": blocks,
    }


def update_item_metadata(
    item_id: str,
    artist: str | None = None,
    title: str | None = None,
    year: str | None = None,
    track_titles: dict[int, str] | None = None,
) -> dict:
    """Actualiza artista, título, año y títulos de pistas de un ítem existente."""
    item = get_raw_item(item_id)
    if item is None:
        raise KeyError(f"Ítem no encontrado: {item_id}")

    if artist is not None and artist.strip():
        item["artist"] = artist.strip()
    if title is not None and title.strip():
        item["title"] = title.strip()
        if item.get("type") == "song" and item.get("tracks"):
            item["tracks"][0]["title"] = item["title"]
    if year is not None:
        cleaned_year = year.strip()
        item["year"] = cleaned_year or None

    if track_titles:
        for t in item.get("tracks") or []:
            num = t.get("number")
            if num in track_titles and str(track_titles[num]).strip():
                t["title"] = str(track_titles[num]).strip()

    save_item(item)
    return get_item(item_id)


def save_uploaded_cover(
    item_id: str,
    content: bytes,
    content_type: str = "",
    filename: str = "",
) -> dict:
    """Guarda una imagen subida por el usuario como nueva portada del ítem."""
    item = get_raw_item(item_id)
    if item is None:
        raise KeyError(f"Ítem no encontrado: {item_id}")

    if not content or len(content) < 64:
        raise ValueError("El archivo de imagen está vacío o es demasiado pequeño.")
    if len(content) > MAX_COVER_BYTES:
        raise ValueError("La imagen supera el límite de 15 MB.")

    ctype = (content_type or "").split(";")[0].strip().lower()
    ext = CONTENT_TYPE_EXT.get(ctype)
    if not ext and filename:
        fext = Path(filename).suffix.lower()
        if fext == ".jpeg":
            fext = ".jpg"
        if fext in (".jpg", ".png", ".webp", ".gif"):
            ext = fext
    if not ext:
        raise ValueError("Formato de imagen no válido (usa PNG, JPG, WEBP o GIF).")

    item_dir = get_item_dir(item_id)
    item_dir.mkdir(parents=True, exist_ok=True)
    for existing in item_dir.glob("cover.*"):
        existing.unlink(missing_ok=True)

    cover_name = f"cover{ext}"
    (item_dir / cover_name).write_bytes(content)
    item["cover"] = cover_name
    item["coverUrl"] = None
    save_item(item)
    return get_item(item_id)


def refresh_item_cover(item_id: str, source: str | None = None) -> dict:
    """Re-descarga la portada de un ítem desde Spotify/Deezer o Genius."""
    item = get_raw_item(item_id)
    if item is None:
        raise KeyError(f"Ítem no encontrado: {item_id}")

    genius_cover_url = None
    if item.get("geniusUrl"):
        html = fetch_html(item["geniusUrl"])
        if html:
            if item.get("type") == "album":
                genius_cover_url = parse_album_page(html, item["geniusUrl"]).get("coverUrl")
            else:
                genius_cover_url = parse_song_page(html, item["geniusUrl"]).get("coverUrl")

    preferred_url = resolve_best_cover_url(
        item.get("artist") or "",
        item.get("title") or "",
        kind="album" if item.get("type") == "album" else "song",
        genius_cover_url=genius_cover_url,
        source_override=source,
    )
    if not preferred_url:
        raise ValueError("No se encontró una portada disponible para este ítem.")

    item_dir = get_item_dir(item_id)
    cover_name = download_image(preferred_url, item_dir, stem="cover")
    if not cover_name and genius_cover_url and genius_cover_url != preferred_url:
        cover_name = download_image(genius_cover_url, item_dir, stem="cover")
        preferred_url = genius_cover_url

    if not cover_name:
        raise ValueError("No se pudo descargar la imagen de portada.")

    item["cover"] = cover_name
    item["coverUrl"] = preferred_url
    save_item(item)
    return get_item(item_id)


def update_track_lyrics(item_id: str, track_number: int, raw_text: str) -> dict:
    """Guarda la letra editada como principal conservando timestamps y snapshot de Genius."""
    item = get_raw_item(item_id)
    if item is None:
        raise KeyError(f"Ítem no encontrado: {item_id}")

    track = next((t for t in item.get("tracks") or [] if t.get("number") == track_number), None)
    if track is None:
        raise LookupError(f"Pista {track_number} no encontrada.")

    if not track.get("geniusUrl"):
        track.pop("geniusLines", None)

    old_lines = track.get("lines") or []
    if "geniusLines" not in track and old_lines and track.get("geniusUrl"):
        track["geniusLines"] = _strip_timestamps(old_lines)

    parsed_new = parse_lyrics_to_lines(raw_text or "")
    track["lines"] = preserve_timestamps_on_edit(old_lines, parsed_new)
    save_item(item)
    return get_item(item_id)


def get_track_genius_diff(item_id: str, track_number: int) -> dict:
    """Devuelve el comparador lado a lado entre la letra actual y el snapshot de Genius."""
    item = get_raw_item(item_id)
    if item is None:
        raise KeyError(f"Ítem no encontrado: {item_id}")

    track = next((t for t in item.get("tracks") or [] if t.get("number") == track_number), None)
    if track is None:
        raise LookupError(f"Pista {track_number} no encontrada.")

    local_lines = track.get("lines") or []
    genius_lines = track.get("geniusLines")
    has_snapshot = isinstance(genius_lines, list) and bool(track.get("geniusUrl"))
    effective_genius = genius_lines if has_snapshot else []

    return {
        "itemId": item_id,
        "trackNumber": track_number,
        "trackTitle": track.get("title") or "",
        "geniusUrl": track.get("geniusUrl"),
        "hasGeniusSnapshot": has_snapshot,
        "localText": lines_to_raw_text(local_lines),
        "geniusText": lines_to_raw_text(effective_genius),
        "diff": compute_lyrics_diff(local_lines, effective_genius) if has_snapshot else None,
    }


def refresh_track_genius_lyrics(item_id: str, track_number: int) -> dict:
    """Consulta la letra actual en Genius para compararla sin sobrescribir la letra local."""
    item = get_raw_item(item_id)
    if item is None:
        raise KeyError(f"Ítem no encontrado: {item_id}")

    track = next((t for t in item.get("tracks") or [] if t.get("number") == track_number), None)
    if track is None:
        raise LookupError(f"Pista {track_number} no encontrada.")

    t_url = track.get("geniusUrl")
    raw_lyrics = ""
    if t_url:
        html = fetch_html(t_url)
        if html:
            raw_lyrics = parse_html_to_lyrics(html)

    if not raw_lyrics or raw_lyrics.startswith("Error:"):
        html, matched_url = try_urls_with_match(
            build_genius_urls(item.get("artist") or "", track.get("title") or "")
        )
        if html:
            raw_lyrics = parse_html_to_lyrics(html)
            t_url = matched_url

    genius_lines = parse_lyrics_to_lines(raw_lyrics)
    if not genius_lines:
        raise ValueError("No se pudo obtener la letra desde Genius para esta pista.")

    track["geniusUrl"] = t_url
    track["geniusLines"] = _strip_timestamps(genius_lines)
    save_item(item)
    return get_track_genius_diff(item_id, track_number)


def revert_track_to_genius(item_id: str, track_number: int) -> dict:
    """Restaura la letra de Genius en la pista conservando marcas de tiempo si existen."""
    item = get_raw_item(item_id)
    if item is None:
        raise KeyError(f"Ítem no encontrado: {item_id}")

    track = next((t for t in item.get("tracks") or [] if t.get("number") == track_number), None)
    if track is None:
        raise LookupError(f"Pista {track_number} no encontrada.")

    genius_lines = track.get("geniusLines")
    if not track.get("geniusUrl") or not isinstance(genius_lines, list) or not genius_lines:
        raise ValueError("No hay copia guardada de Genius para restaurar. Consulta Genius primero.")

    old_lines = track.get("lines") or []
    track["lines"] = preserve_timestamps_on_edit(old_lines, genius_lines)
    save_item(item)
    return get_item(item_id)


def _remove_track_audio_files(item_id: str, track: dict) -> None:
    """Elimina del disco el MP3 y la caché de Whisper de una pista."""
    item_dir = get_item_dir(item_id)
    audio_rel = track.get("audio")
    if audio_rel:
        audio_path = resolve_media_path(item_id, audio_rel)
        if audio_path is not None:
            audio_path.unlink(missing_ok=True)
    track_num = int(track.get("number") or 0)
    sync_cache_dir = item_dir / "sync_cache"
    if track_num > 0 and sync_cache_dir.is_dir():
        prefix = f"{track_num:02d}-"
        for f in sync_cache_dir.iterdir():
            if f.is_file() and f.name.startswith(prefix):
                f.unlink(missing_ok=True)


def delete_item_cover(item_id: str) -> dict:
    """Elimina la portada local de un ítem."""
    item = get_raw_item(item_id)
    if item is None:
        raise KeyError(f"Ítem no encontrado: {item_id}")

    item_dir = get_item_dir(item_id)
    for existing in item_dir.glob("cover.*"):
        existing.unlink(missing_ok=True)
    item["cover"] = None
    item["coverUrl"] = None
    save_item(item)
    return get_item(item_id)


def delete_track_audio(item_id: str, track_number: int) -> dict:
    """Elimina el audio y marcas de tiempo de una pista conservando la letra."""
    item = get_raw_item(item_id)
    if item is None:
        raise KeyError(f"Ítem no encontrado: {item_id}")

    track = next((t for t in item.get("tracks") or [] if t.get("number") == track_number), None)
    if track is None:
        raise LookupError(f"Pista {track_number} no encontrada.")

    _remove_track_audio_files(item_id, track)
    track.pop("audio", None)
    track.pop("duration", None)
    track["lines"] = _strip_timestamps(track.get("lines") or [])
    save_item(item)
    return get_item(item_id)


def delete_track_from_item(item_id: str, track_number: int) -> dict:
    """Elimina una pista de un álbum y renumera las pistas restantes."""
    item = get_raw_item(item_id)
    if item is None:
        raise KeyError(f"Ítem no encontrado: {item_id}")

    tracks = item.get("tracks") or []
    if len(tracks) <= 1:
        raise ValueError("No se puede eliminar la única pista; elimina el ítem completo.")

    target = next((t for t in tracks if t.get("number") == track_number), None)
    if target is None:
        raise LookupError(f"Pista {track_number} no encontrada.")

    _remove_track_audio_files(item_id, target)
    remaining = [t for t in tracks if t.get("number") != track_number]
    for new_num, tr in enumerate(remaining, start=1):
        tr["number"] = new_num
    item["tracks"] = remaining
    save_item(item)
    return get_item(item_id)


def _sanitize_words(raw_words: object) -> list[dict]:
    """Normaliza timings de palabra recibidos desde el editor."""
    if not isinstance(raw_words, list):
        return []
    cleaned: list[dict] = []
    for word in raw_words:
        if not isinstance(word, dict):
            continue
        text = str(word.get("text") or "").strip()
        if not text:
            continue
        try:
            start = float(word.get("start"))
            end = float(word.get("end"))
        except (TypeError, ValueError):
            continue
        start = max(0.0, start)
        end = max(start + 0.03, end)
        cleaned.append({"text": text, "start": round(start, 3), "end": round(end, 3)})
    cleaned.sort(key=lambda item: item["start"])
    return cleaned


def save_track_timed_lines(item_id: str, track_number: int, lines: list[dict]) -> dict:
    """Guarda versos con tiempos explícitos desde el editor de tiempos."""
    item = get_raw_item(item_id)
    if item is None:
        raise KeyError(f"Ítem no encontrado: {item_id}")

    track = next((t for t in item.get("tracks") or [] if t.get("number") == track_number), None)
    if track is None:
        raise LookupError(f"Pista {track_number} no encontrada.")

    if not track.get("geniusUrl"):
        track.pop("geniusLines", None)

    old_lines = track.get("lines") or []
    if "geniusLines" not in track and old_lines and track.get("geniusUrl"):
        track["geniusLines"] = _strip_timestamps(old_lines)

    def _text_key(text: str) -> str:
        return re.sub(r"\s+", " ", (text or "").strip().lower())

    old_words: dict[tuple, list] = {}
    for line in old_lines:
        if not isinstance(line.get("words"), list) or not isinstance(line.get("start"), (int, float)):
            continue
        key = (
            _text_key(line.get("text", "")),
            round(float(line["start"]), 3),
            round(float(line.get("end") or 0), 3),
        )
        old_words[key] = line["words"]

    cleaned: list[dict] = []
    prev_sec: str | None = None
    for idx, raw in enumerate(lines or []):
        text = str(raw.get("text") or "").strip()
        if not text:
            continue
        sec_raw = raw.get("section")
        section = str(sec_raw).strip() if sec_raw else None
        sec_start = bool(raw.get("sectionStart")) or (section is not None and (idx == 0 or section != prev_sec))
        prev_sec = section
        entry: dict = {
            "text": text,
            "section": section,
            "sectionStart": sec_start,
        }
        st = raw.get("start")
        en = raw.get("end")
        if isinstance(st, (int, float)):
            start_f = round(max(0.0, float(st)), 3)
            entry["start"] = start_f
            if isinstance(en, (int, float)):
                entry["end"] = round(max(start_f + 0.1, float(en)), 3)
            else:
                entry["end"] = round(start_f + 2.0, 3)
            conf = raw.get("confidence")
            entry["confidence"] = round(float(conf), 3) if isinstance(conf, (int, float)) else 1.0
            tokens = text.split()
            incoming_words = _sanitize_words(raw.get("words"))
            key = (_text_key(text), entry["start"], entry["end"])
            if incoming_words and len(incoming_words) == len(tokens):
                entry["words"] = incoming_words
            elif key in old_words and len(old_words[key]) == len(tokens):
                entry["words"] = old_words[key]
            else:
                entry["words"] = build_line_word_timings(text, entry["start"], entry["end"])
        cleaned.append(entry)

    track["lines"] = cleaned
    save_item(item)
    return get_item(item_id)
