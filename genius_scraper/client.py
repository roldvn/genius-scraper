from pathlib import Path
from urllib.parse import quote_plus, urlparse

import requests

DEFAULT_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/124.0.0.0 Safari/537.36"
    )
}

CONTENT_TYPE_EXT = {
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif",
}


def fetch_html(url: str, headers: dict = DEFAULT_HEADERS) -> str:
    """Realiza la petición HTTP y devuelve el HTML de la página."""
    try:
        response = requests.get(url, headers=headers, timeout=15)
    except requests.RequestException:
        return ""
    if response.status_code == 200:
        return response.text
    return ""


def try_urls(urls: list[str]) -> str:
    """Intenta descargar el HTML de una lista de URLs hasta que una funcione."""
    for url in urls:
        html = fetch_html(url)
        if html:
            return html
    return ""


def try_urls_with_match(urls: list[str]) -> tuple[str, str]:
    """Intenta descargar HTML de una lista de URLs devolviendo (html, url_usada)."""
    for url in urls:
        html = fetch_html(url)
        if html:
            return html, url
    return "", ""


def _normalize_search_hit(hit_type: str, result: dict) -> dict | None:
    """Normaliza un resultado de la API multi-búsqueda de Genius."""
    url = result.get("url") or ""
    if not url:
        return None

    if hit_type == "album":
        artist_obj = result.get("artist") or {}
        artist = artist_obj.get("name") or result.get("artist_names") or ""
        title = result.get("name") or result.get("title") or ""
        cover = result.get("cover_art_url") or result.get("header_image_url")
        release = result.get("release_date_components") or {}
        year = str(release.get("year")) if release.get("year") else None
    elif hit_type == "song":
        artist_obj = result.get("primary_artist") or {}
        artist = result.get("artist_names") or artist_obj.get("name") or ""
        title = result.get("title") or result.get("title_with_featured") or ""
        cover = result.get("song_art_image_thumbnail_url") or result.get("header_image_thumbnail_url") or result.get("song_art_image_url")
        release = result.get("release_date_components") or {}
        year = str(release.get("year")) if release.get("year") else None
        if not year and result.get("release_date_for_display"):
            year = str(result["release_date_for_display"])[-4:]
            if not year.isdigit():
                year = None
    else:
        return None

    if not title:
        return None

    return {
        "type": hit_type,
        "title": title,
        "artist": artist,
        "url": url,
        "coverUrl": cover,
        "year": year,
    }


def search_genius(query: str, kind: str = "all", limit: int = 10) -> list[dict]:
    """Busca álbumes y canciones usando el endpoint público multi-search de Genius."""
    q = (query or "").strip()
    if not q:
        return []

    url = f"https://genius.com/api/search/multi?q={quote_plus(q)}&per_page=5"
    headers = {**DEFAULT_HEADERS, "Accept": "application/json"}
    try:
        resp = requests.get(url, headers=headers, timeout=15)
        if resp.status_code != 200:
            return []
        payload = resp.json()
    except (requests.RequestException, ValueError):
        return []

    sections = ((payload.get("response") or {}).get("sections")) or []
    allowed_types = {"album", "song"} if kind == "all" else {kind}
    results: list[dict] = []
    seen_urls: set[str] = set()

    for section in sections:
        sec_type = section.get("type")
        if sec_type not in ("top_hit", "album", "song"):
            continue
        for hit in section.get("hits") or []:
            hit_type = hit.get("type") or sec_type
            if hit_type not in allowed_types:
                continue
            norm = _normalize_search_hit(hit_type, hit.get("result") or {})
            if not norm or norm["url"] in seen_urls:
                continue
            seen_urls.add(norm["url"])
            results.append(norm)
            if len(results) >= limit:
                return results

    return results


def download_image(url: str, dest_dir: Path, stem: str = "cover") -> str | None:
    """Descarga una imagen de portada en dest_dir y devuelve el nombre de archivo."""
    if not url or not url.startswith(("http://", "https://")):
        return None

    try:
        resp = requests.get(url, headers=DEFAULT_HEADERS, timeout=15)
    except requests.RequestException:
        return None

    if resp.status_code != 200 or len(resp.content) < 500:
        return None

    ctype = (resp.headers.get("Content-Type") or "").split(";")[0].strip().lower()
    if ctype and not ctype.startswith("image/"):
        return None

    ext = CONTENT_TYPE_EXT.get(ctype)
    if not ext:
        path_ext = Path(urlparse(url).path).suffix.lower()
        ext = path_ext if path_ext in (".jpg", ".jpeg", ".png", ".webp", ".gif") else ".jpg"
        if ext == ".jpeg":
            ext = ".jpg"

    dest_dir.mkdir(parents=True, exist_ok=True)
    for existing in dest_dir.glob(f"{stem}.*"):
        existing.unlink(missing_ok=True)

    filename = f"{stem}{ext}"
    (dest_dir / filename).write_bytes(resp.content)
    return filename
