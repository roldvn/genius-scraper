import json
import re
import subprocess
import tempfile
from pathlib import Path
from typing import Callable
from urllib.parse import urlparse

from bs4 import BeautifulSoup

from genius_scraper.client import (
    DEFAULT_HEADERS,
    download_image,
    fetch_html,
    search_genius,
    try_urls_with_match,
)
from genius_scraper.covers import resolve_best_cover_url
from genius_scraper.library import (
    _now_iso,
    _strip_timestamps,
    add_album,
    add_song,
    get_item,
    get_item_dir,
    get_raw_item,
    save_item,
    save_uploaded_cover,
)
from genius_scraper.parser import parse_html_to_lyrics, parse_lyrics_to_lines
from genius_scraper.settings import is_transcription_configured, load_settings
from genius_scraper.sync import (
    download_audio,
    probe_duration,
    sync_item_track,
    title_match_ratio,
    transcribe_item_track_draft,
)
from genius_scraper.utils import (
    build_genius_urls,
    detect_genius_url_type,
    make_item_id,
    sanitize_name,
)

MAX_AUDIO_BYTES = 100 * 1024 * 1024
ALLOWED_AUDIO_EXTS = {".mp3", ".m4a", ".wav", ".flac", ".ogg", ".opus", ".webm", ".aac"}
ProgressCallback = Callable[[str, str, int, int], None]

SPOTIFY_URL_RE = re.compile(
    r"https?://open\.spotify\.com/(?:intl-[a-z-]+/)?(album|track)/([A-Za-z0-9]+)",
    re.IGNORECASE,
)


def detect_media_source(url: str) -> str:
    """Identifica la fuente de una URL multimedia."""
    if not url:
        return "unknown"
    parsed = urlparse(url.strip())
    host = (parsed.netloc or "").lower()
    if "genius.com" in host:
        return "genius"
    if "spotify.com" in host:
        return "spotify"
    if "soundcloud.com" in host or "on.soundcloud.com" in host:
        return "soundcloud"
    if "youtube.com" in host or "youtu.be" in host or "music.youtube.com" in host:
        return "youtube"
    if parsed.scheme in ("http", "https") and host:
        return "ytdlp"
    return "unknown"


def _upgrade_spotify_cover_url(url: str | None) -> str | None:
    if not url:
        return None
    if "ab67616d00001e02" in url:
        return url.replace("ab67616d00001e02", "ab67616d0000b273")
    return url


def parse_spotify_url(url: str) -> dict:
    """Extrae artista, título, portada y tracklist desde la página embed pública de Spotify."""
    m = SPOTIFY_URL_RE.search(url.strip())
    if not m:
        raise ValueError("URL de Spotify no válida (usa un enlace de álbum o canción).")

    sp_kind = m.group(1).lower()
    sp_id = m.group(2)
    embed_url = f"https://open.spotify.com/embed/{sp_kind}/{sp_id}"
    html = fetch_html(embed_url, headers=DEFAULT_HEADERS)
    if not html:
        raise ValueError("No se pudo obtener la información de Spotify.")

    soup = BeautifulSoup(html, "html.parser")
    script = soup.find("script", id="__NEXT_DATA__")
    if not script or not script.string:
        raise ValueError("Spotify no devolvió metadatos legibles para este enlace.")

    try:
        payload = json.loads(script.string)
    except ValueError as exc:
        raise ValueError("Error al leer metadatos de Spotify.") from exc

    entity = (
        (((payload.get("props") or {}).get("pageProps") or {}).get("state") or {})
        .get("data", {})
        .get("entity", {})
    )
    if not entity:
        raise ValueError("No se encontró la entidad en Spotify.")

    title = (entity.get("name") or entity.get("title") or "").strip()
    artists_list = entity.get("artists") or []
    artist = ", ".join(a.get("name") for a in artists_list if a.get("name")) or (entity.get("subtitle") or "").strip()

    release = str(entity.get("releaseDate") or "")
    year_m = re.search(r"\b(19|20)\d{2}\b", release)
    year = year_m.group(0) if year_m else None

    images = ((entity.get("visualIdentity") or {}).get("image")) or []
    cover_url = None
    if images:
        images_sorted = sorted(images, key=lambda im: int(im.get("maxWidth") or 0), reverse=True)
        cover_url = images_sorted[0].get("url")

    tracks_out: list[dict] = []
    if sp_kind == "album":
        for idx, t in enumerate(entity.get("trackList") or [], start=1):
            t_title = (t.get("title") or "").strip()
            t_artist = (t.get("subtitle") or artist or "").strip()
            dur_ms = t.get("duration") or 0
            if t_title:
                tracks_out.append({
                    "number": idx,
                    "title": t_title,
                    "artist": t_artist,
                    "duration": round(dur_ms / 1000.0, 3) if dur_ms else None,
                })
    else:
        dur_ms = entity.get("duration") or 0
        tracks_out.append({
            "number": 1,
            "title": title,
            "artist": artist,
            "duration": round(dur_ms / 1000.0, 3) if dur_ms else None,
        })

    return {
        "type": "album" if sp_kind == "album" else "song",
        "artist": artist or "Desconocido",
        "title": title or "Sin título",
        "year": year,
        "coverUrl": _upgrade_spotify_cover_url(cover_url),
        "fallbackCoverUrl": cover_url,
        "spotifyUrl": f"https://open.spotify.com/{sp_kind}/{sp_id}",
        "tracks": tracks_out,
    }


def _find_genius_lyrics_for_track(artist: str, title: str) -> tuple[list[dict], str | None]:
    """Busca letra en Genius para una pista por URL directa o búsqueda multi."""
    html, matched_url = try_urls_with_match(build_genius_urls(artist, title))
    raw = parse_html_to_lyrics(html) if html else ""
    if not raw or raw.startswith("Error:"):
        hits = search_genius(f"{artist} {title}", kind="song", limit=3)
        for h in hits:
            h_url = h.get("url")
            if not h_url:
                continue
            if title_match_ratio(title, h.get("title") or "") < 0.5:
                continue
            h_html = fetch_html(h_url)
            h_raw = parse_html_to_lyrics(h_html) if h_html else ""
            if h_raw and not h_raw.startswith("Error:"):
                raw = h_raw
                matched_url = h_url
                break
    lines = parse_lyrics_to_lines(raw)
    return lines, matched_url if lines else None


def add_from_spotify(
    url: str,
    try_genius: bool = True,
    sync_audio: bool = False,
    transcribe_if_missing: bool = True,
    progress_cb: ProgressCallback | None = None,
) -> dict:
    """Importa un álbum o canción desde Spotify, con portada oficial y letras de Genius o Whisper."""
    if progress_cb:
        progress_cb("resolving", "Leyendo datos de Spotify...", 0, 1)

    sp = parse_spotify_url(url)
    artist = sp["artist"]
    title = sp["title"]
    item_id = make_item_id(artist, title)
    item_dir = get_item_dir(item_id)
    existing = get_raw_item(item_id)

    if progress_cb:
        progress_cb("cover", f"Descargando carátula de {title}...", 0, len(sp["tracks"]))

    cover_filename = None
    for cand_cov in (sp.get("coverUrl"), sp.get("fallbackCoverUrl")):
        if cand_cov:
            cover_filename = download_image(cand_cov, item_dir, stem="cover")
            if cover_filename:
                break
    if not cover_filename and existing:
        cover_filename = existing.get("cover")

    tracks_data: list[dict] = []
    total = len(sp["tracks"])
    missing_lyrics_nums: list[int] = []
    found_lyrics_nums: list[int] = []

    for idx, t_info in enumerate(sp["tracks"], start=1):
        t_title = t_info["title"]
        t_artist = t_info.get("artist") or artist
        lines: list[dict] = []
        g_url: str | None = None
        if try_genius:
            if progress_cb:
                progress_cb("scraping", f"{idx}/{total} · Buscando letra: {t_title}", idx, total)
            lines, g_url = _find_genius_lyrics_for_track(t_artist, t_title)

        entry: dict = {
            "number": idx,
            "title": t_title,
            "geniusUrl": g_url,
            "lines": lines,
        }
        if lines:
            entry["geniusLines"] = _strip_timestamps(lines)
            found_lyrics_nums.append(idx)
        else:
            missing_lyrics_nums.append(idx)
        tracks_data.append(entry)

    item = {
        "id": item_id,
        "type": sp["type"],
        "artist": artist,
        "title": title,
        "year": sp.get("year"),
        "geniusUrl": None,
        "sourceUrl": sp["spotifyUrl"],
        "cover": cover_filename,
        "coverUrl": sp.get("coverUrl"),
        "createdAt": (existing or {}).get("createdAt") or _now_iso(),
        "tracks": tracks_data,
    }
    save_item(item)

    ready, _, _ = is_transcription_configured()
    if sync_audio and ready:
        for idx in found_lyrics_nums:
            sync_item_track(item_id, idx, progress_cb=progress_cb, step_idx=idx, step_total=total)

    if transcribe_if_missing and ready and missing_lyrics_nums:
        for idx in missing_lyrics_nums:
            transcribe_item_track_draft(item_id, idx, progress_cb=progress_cb)

    return get_item(item_id)


def probe_ytdlp_url(url: str) -> dict:
    """Extrae metadatos de SoundCloud, YouTube o URL compatible mediante yt-dlp."""
    cmd = ["python3", "-m", "yt_dlp", "--js-runtimes", "node", "--dump-single-json", "--flat-playlist", url]
    import sys

    cmd[0] = sys.executable
    proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if proc.returncode != 0 or not proc.stdout.strip():
        raise ValueError(f"No se pudo leer la URL con yt-dlp: {proc.stderr.strip()[:250]}")
    try:
        return json.loads(proc.stdout)
    except ValueError as exc:
        raise ValueError("yt-dlp no devolvió JSON válido para esta URL.") from exc


def _split_artist_title(raw_title: str, uploader: str) -> tuple[str, str]:
    clean_title = (raw_title or "").strip()
    clean_uploader = re.sub(r"\s*-\s*Topic$", "", uploader or "", flags=re.IGNORECASE).strip()
    for sep in (" - ", " – ", " — "):
        if sep in clean_title:
            a, t = clean_title.split(sep, 1)
            if a.strip() and t.strip():
                return a.strip(), t.strip()
    return clean_uploader or "Desconocido", clean_title or "Sin título"


def add_from_media_url(
    url: str,
    artist: str | None = None,
    title: str | None = None,
    try_genius: bool = True,
    sync_audio: bool = True,
    transcribe_if_missing: bool = True,
    progress_cb: ProgressCallback | None = None,
) -> dict:
    """Importa una canción o playlist/álbum desde SoundCloud, YouTube u otra URL soportada."""
    if progress_cb:
        progress_cb("resolving", "Analizando enlace multimedia...", 0, 1)

    info = probe_ytdlp_url(url)
    entries = info.get("entries")
    is_playlist = isinstance(entries, list) and len(entries) > 0

    raw_title = title or info.get("title") or ""
    raw_artist = artist or info.get("artist") or info.get("creator") or info.get("uploader") or ""
    guessed_artist, guessed_title = _split_artist_title(raw_title, raw_artist)
    final_artist = (artist or guessed_artist).strip()
    final_title = (title or guessed_title).strip()

    item_id = make_item_id(final_artist, final_title)
    item_dir = get_item_dir(item_id)
    existing = get_raw_item(item_id)

    thumb = info.get("thumbnail")
    if not thumb and info.get("thumbnails"):
        thumb = info["thumbnails"][-1].get("url")
    pref_cover = resolve_best_cover_url(final_artist, final_title, kind="album" if is_playlist else "song", genius_cover_url=thumb)
    cover_filename = download_image(pref_cover, item_dir, stem="cover") if pref_cover else None
    if not cover_filename and thumb and thumb != pref_cover:
        cover_filename = download_image(thumb, item_dir, stem="cover")
    if not cover_filename and existing:
        cover_filename = existing.get("cover")

    quality = (load_settings().get("audio") or {}).get("quality") or "192K"
    raw_entries = entries if is_playlist else [info]
    total = len(raw_entries)

    tracks_data: list[dict] = []
    ready, _, _ = is_transcription_configured()
    to_sync: list[int] = []
    to_transcribe: list[int] = []

    for idx, ent in enumerate(raw_entries, start=1):
        ent_url = ent.get("webpage_url") or ent.get("url") or url
        ent_title_raw = ent.get("title") or f"Pista {idx}"
        ent_uploader = ent.get("artist") or ent.get("uploader") or final_artist
        _, ent_title = _split_artist_title(ent_title_raw, ent_uploader)
        if not is_playlist and title:
            ent_title = final_title
        slug = sanitize_name(ent_title) or f"track-{idx}"

        if progress_cb:
            progress_cb("downloading", f"{idx}/{total} · Descargando audio: {ent_title}", idx, total)

        mp3_path = item_dir / "audio" / f"{idx:02d}-{slug}.mp3"
        download_audio(ent_url, mp3_path, force=False, quality=quality)
        duration = probe_duration(mp3_path)

        lines: list[dict] = []
        g_url: str | None = None
        if try_genius:
            lines, g_url = _find_genius_lyrics_for_track(final_artist, ent_title)

        tr_entry: dict = {
            "number": idx,
            "title": ent_title,
            "geniusUrl": g_url,
            "audio": f"audio/{idx:02d}-{slug}.mp3",
            "duration": round(duration, 3),
            "lines": lines,
        }
        if lines:
            tr_entry["geniusLines"] = _strip_timestamps(lines)
            to_sync.append(idx)
        else:
            to_transcribe.append(idx)
        tracks_data.append(tr_entry)

    item = {
        "id": item_id,
        "type": "album" if is_playlist else "song",
        "artist": final_artist,
        "title": final_title,
        "year": None,
        "geniusUrl": None,
        "sourceUrl": url,
        "cover": cover_filename,
        "coverUrl": pref_cover,
        "createdAt": (existing or {}).get("createdAt") or _now_iso(),
        "tracks": tracks_data,
    }
    save_item(item)

    if ready and sync_audio and to_sync:
        for idx in to_sync:
            try:
                sync_item_track(item_id, idx, progress_cb=progress_cb, step_idx=idx, step_total=total)
            except Exception as exc:  # noqa: BLE001 - no abortar el álbum por una pista
                print(f"!!! Falló la sincronización de la pista {idx}: {exc}")

    if ready and transcribe_if_missing and to_transcribe:
        for idx in to_transcribe:
            try:
                transcribe_item_track_draft(item_id, idx, progress_cb=progress_cb)
            except Exception as exc:  # noqa: BLE001
                print(f"!!! Falló la transcripción de la pista {idx}: {exc}")

    return get_item(item_id)


def add_from_local_audio(
    audio_bytes: bytes,
    filename: str,
    artist: str,
    title: str,
    cover_bytes: bytes | None = None,
    cover_content_type: str = "",
    cover_filename: str = "",
) -> dict:
    """Importa un archivo de audio local convirtiéndolo a MP3 en la biblioteca."""
    if not audio_bytes or len(audio_bytes) < 256:
        raise ValueError("El archivo de audio está vacío o es inválido.")
    if len(audio_bytes) > MAX_AUDIO_BYTES:
        raise ValueError("El archivo de audio supera el límite de 100 MB.")

    ext = Path(filename or "audio.mp3").suffix.lower()
    if ext not in ALLOWED_AUDIO_EXTS:
        raise ValueError(f"Formato no soportado ({ext}). Usa MP3, M4A, WAV, FLAC, OGG o OPUS.")

    final_artist = (artist or "").strip()
    final_title = (title or "").strip()
    if not final_artist or not final_title:
        raise ValueError("Indica artista y título.")

    item_id = make_item_id(final_artist, final_title)
    item_dir = get_item_dir(item_id)
    audio_dir = item_dir / "audio"
    audio_dir.mkdir(parents=True, exist_ok=True)
    existing = get_raw_item(item_id)

    slug = sanitize_name(final_title) or "track-1"
    dest_mp3 = audio_dir / f"01-{slug}.mp3"

    if ext == ".mp3":
        dest_mp3.write_bytes(audio_bytes)
    else:
        with tempfile.NamedTemporaryFile(suffix=ext, delete=False) as tmp:
            tmp.write(audio_bytes)
            tmp_path = Path(tmp.name)
        try:
            proc = subprocess.run(
                [
                    "ffmpeg", "-y", "-loglevel", "error",
                    "-i", str(tmp_path),
                    "-vn", "-codec:a", "libmp3lame", "-b:a", "192k",
                    str(dest_mp3),
                ],
                capture_output=True,
                text=True,
                check=False,
            )
            if proc.returncode != 0 or not dest_mp3.is_file():
                raise ValueError(f"No se pudo convertir el audio con ffmpeg: {proc.stderr[:200]}")
        finally:
            tmp_path.unlink(missing_ok=True)

    duration = probe_duration(dest_mp3)

    saved_cover = existing.get("cover") if existing else None
    pref_cover = None
    if not cover_bytes:
        pref_cover = resolve_best_cover_url(final_artist, final_title, kind="song")
        if pref_cover:
            dl = download_image(pref_cover, item_dir, stem="cover")
            if dl:
                saved_cover = dl

    item = {
        "id": item_id,
        "type": "song",
        "artist": final_artist,
        "title": final_title,
        "year": None,
        "geniusUrl": None,
        "sourceUrl": "local-file",
        "cover": saved_cover,
        "coverUrl": pref_cover,
        "createdAt": (existing or {}).get("createdAt") or _now_iso(),
        "tracks": [
            {
                "number": 1,
                "title": final_title,
                "geniusUrl": None,
                "audio": f"audio/01-{slug}.mp3",
                "duration": round(duration, 3),
                "lines": (existing.get("tracks") or [{}])[0].get("lines", []) if existing else [],
            }
        ],
    }
    save_item(item)

    if cover_bytes:
        save_uploaded_cover(item_id, cover_bytes, cover_content_type, cover_filename)

    return get_item(item_id)


def import_from_url(
    url: str,
    artist: str | None = None,
    title: str | None = None,
    sync_audio: bool = False,
    try_genius: bool = True,
    transcribe_if_missing: bool = True,
    progress_cb: ProgressCallback | None = None,
) -> dict:
    """Enruta una URL de Genius, Spotify, SoundCloud o YouTube al importador adecuado."""
    source = detect_media_source(url)
    if source == "genius":
        g_type = detect_genius_url_type(url)
        if g_type == "album":
            return add_album(url=url, artist=artist, title=title, sync_audio=sync_audio, progress_cb=progress_cb)
        return add_song(url=url, artist=artist, title=title, sync_audio=sync_audio, progress_cb=progress_cb)

    if source == "spotify":
        return add_from_spotify(
            url=url,
            try_genius=try_genius,
            sync_audio=sync_audio,
            transcribe_if_missing=transcribe_if_missing,
            progress_cb=progress_cb,
        )

    if source in ("soundcloud", "youtube", "ytdlp"):
        return add_from_media_url(
            url=url,
            artist=artist,
            title=title,
            try_genius=try_genius,
            sync_audio=sync_audio,
            transcribe_if_missing=transcribe_if_missing,
            progress_cb=progress_cb,
        )

    raise ValueError("URL no reconocida. Pega un enlace de Spotify, SoundCloud, YouTube o Genius.")
