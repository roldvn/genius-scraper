import re
import unicodedata
from urllib.parse import urlparse


def sanitize_name(name: str) -> str:
    """Limpia y normaliza el nombre para la URL de Genius."""
    normalized = unicodedata.normalize("NFKD", name)
    ascii_text = "".join(ch for ch in normalized if not unicodedata.combining(ch))
    ascii_text = ascii_text.lower()
    ascii_text = re.sub(r"[^a-z0-9\s-]", "", ascii_text)
    ascii_text = re.sub(r"[\s-]+", "-", ascii_text)
    return ascii_text.strip("-")


def build_genius_url(artist: str, song: str, capitalize: bool = True) -> str:
    """Construye la URL de Genius (con o sin capitalización)."""
    artist_s = sanitize_name(artist)
    song_s = sanitize_name(song)

    if capitalize:
        artist_s, song_s = artist_s.capitalize(), song_s.capitalize()

    return f"https://genius.com/{artist_s}-{song_s}-lyrics"


def build_genius_urls(artist: str, song: str) -> list[str]:
    """Genera URLs candidatas de Genius deduplicadas para una canción."""
    variants = [song]
    if "&" in song:
        variants.append(song.replace("&", "and"))
        variants.append(song.replace("&", "y"))
    if "vs." in song.lower():
        variants.append(re.sub(r"vs\.", "vs", song, flags=re.IGNORECASE))

    urls: list[str] = []
    for variant in variants:
        urls.append(build_genius_url(artist, variant, capitalize=True))
        urls.append(build_genius_url(artist, variant, capitalize=False))

    return list(dict.fromkeys(urls))


def build_genius_album_urls(artist: str, album: str) -> list[str]:
    """Genera URLs candidatas de Genius deduplicadas para un álbum."""
    variants = [album]
    if "&" in album:
        variants.append(album.replace("&", "and"))
        variants.append(album.replace("&", "y"))

    artist_s = sanitize_name(artist)
    urls: list[str] = []
    for variant in variants:
        album_s = sanitize_name(variant)
        if not artist_s or not album_s:
            continue
        urls.append(f"https://genius.com/albums/{artist_s.capitalize()}/{album_s.capitalize()}")
        urls.append(f"https://genius.com/albums/{artist_s}/{album_s}")
    return list(dict.fromkeys(urls))


def make_item_id(artist: str, title: str) -> str:
    """Genera un identificador URL-safe y único por artista y título."""
    a = sanitize_name(artist)
    t = sanitize_name(title)
    parts = [p for p in (a, t) if p]
    item_id = "--".join(parts) if parts else "item"
    if not item_id[0].isalnum():
        item_id = f"i-{item_id}"
    return item_id


def detect_genius_url_type(url: str) -> str | None:
    """Detecta si una URL de Genius corresponde a un álbum o a una canción."""
    if not url:
        return None
    parsed = urlparse(url.strip())
    host = (parsed.netloc or "").lower()
    if "genius.com" not in host:
        return None
    path = (parsed.path or "").strip("/")
    if not path:
        return None
    if path.startswith("albums/"):
        return "album"
    if path.endswith("-lyrics") or (
        not path.startswith("artists/")
        and not path.startswith("songs/")
        and "/" not in path
    ):
        return "song"
    return None
