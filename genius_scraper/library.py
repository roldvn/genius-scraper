import json
import os
import re
import shutil
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable

from genius_scraper.client import (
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
from genius_scraper.sync import sync_item_all, sync_item_track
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
    if resolve_media_path(item_id, cover_filename) is None:
        return None
    return f"/media/{item_id}/{cover_filename}"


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
        tracks_out.append(
            {
                **t,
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
