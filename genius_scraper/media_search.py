import json
import subprocess
import sys

SOURCE_PREFIX = {
    "soundcloud": "scsearch",
    "youtube": "ytsearch",
}


def _best_thumbnail(entry: dict) -> str | None:
    thumb = entry.get("thumbnail")
    if thumb:
        return thumb
    thumbs = entry.get("thumbnails") or []
    if not thumbs:
        return None
    preferred = sorted(
        thumbs,
        key=lambda t: (t.get("width") or 0) * (t.get("height") or 0),
        reverse=True,
    )
    return preferred[0].get("url")


def search_media(query: str, source: str = "soundcloud", limit: int = 20) -> list[dict]:
    """Busca canciones en SoundCloud o YouTube usando yt-dlp (sin descargar)."""
    query = (query or "").strip()
    if not query:
        return []
    prefix = SOURCE_PREFIX.get(source)
    if not prefix:
        raise ValueError(f"Fuente de búsqueda no soportada: {source}")

    proc = subprocess.run(
        [
            sys.executable, "-m", "yt_dlp", "--js-runtimes", "node",
            "--flat-playlist", "--no-warnings", "--dump-json",
            f"{prefix}{max(1, min(limit, 30))}:{query}",
        ],
        capture_output=True,
        text=True,
        check=False,
        timeout=90,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"Error buscando en {source}: {proc.stderr.strip()[:300]}")

    results: list[dict] = []
    for line in proc.stdout.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            entry = json.loads(line)
        except json.JSONDecodeError:
            continue

        url = entry.get("webpage_url") or entry.get("url")
        if not url or not str(url).startswith("http"):
            continue

        title = (entry.get("title") or "").strip()
        if not title:
            continue
        artist = (
            entry.get("artist")
            or entry.get("creator")
            or entry.get("uploader")
            or entry.get("channel")
            or ""
        )
        results.append(
            {
                "id": entry.get("id"),
                "title": title,
                "artist": artist.strip(),
                "duration": entry.get("duration"),
                "url": url,
                "source": source,
                "coverUrl": _best_thumbnail(entry),
                "type": "song",
            }
        )
    return results
