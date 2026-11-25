import json
import re
from urllib.parse import urlparse

from bs4 import BeautifulSoup

FORBIDDEN_WORDS = [
    "Contributors", "Translations", "Lyrics", "Read More",
    "Español", "Deutsch", "Türkçe", "Français", "Italiano",
    "Português", "Русский", "Embed",
]


def get_lyrics_containers(soup: BeautifulSoup) -> list:
    """Obtiene los contenedores de letras (div con data-lyrics-container='true')."""
    return soup.find_all("div", {"data-lyrics-container": "true"})


def is_lyrics_start(line: str, forbidden: list[str]) -> bool:
    """Determina si una línea es el comienzo de la letra real."""
    if line.startswith("["):
        return True
    return len(line) > 0 and not any(word in line for word in forbidden)


def clean_metadata_headers(raw_lyrics: str, forbidden: list[str]) -> str:
    """Limpia la cabecera de metadatos (contribuidores, traducciones, etc)."""
    lines = raw_lyrics.split("\n")
    cleaned = []
    skip = True
    for line in lines:
        if skip and is_lyrics_start(line, forbidden):
            skip = False
        if not skip:
            cleaned.append(line)
    return "\n".join(cleaned).strip()


def _extract_container_text(container) -> str:
    """Extrae el texto de un contenedor respetando saltos de línea sin partir enlaces."""
    for excluded in container.find_all(attrs={"data-exclude-from-selection": "true"}):
        excluded.decompose()
    for br in container.find_all("br"):
        br.replace_with("\n")

    lines = [line.rstrip() for line in container.get_text().splitlines()]
    text = "\n".join(lines).strip()
    return re.sub(r"\n{3,}", "\n\n", text)


def parse_html_to_lyrics(html: str) -> str:
    """Convierte el HTML bruto en una cadena de texto con la letra limpia."""
    if not html:
        return "Error: No se pudo obtener la página."

    soup = BeautifulSoup(html, "html.parser")
    containers = get_lyrics_containers(soup)

    if not containers:
        return "Error: No se encontraron contenedores de letras."

    parts = [_extract_container_text(c) for c in containers]
    combined = "\n\n".join(part for part in parts if part)
    cleaned = clean_metadata_headers(combined, FORBIDDEN_WORDS)
    cleaned = re.sub(r"\d*Embed$", "", cleaned).rstrip()
    return re.sub(r"\n{3,}", "\n\n", cleaned)


def parse_lyrics_to_lines(raw_lyrics: str) -> list[dict]:
    """Convierte el texto de Genius en versos estructurados con etiquetas de sección."""
    if not raw_lyrics or raw_lyrics.startswith("Error:"):
        return []

    items: list[dict] = []
    current_section: str | None = None
    pending_section_start = False

    for raw_line in raw_lyrics.splitlines():
        line = raw_line.strip()
        if not line:
            continue

        if re.match(r"^\[.+\]$", line):
            label = line[1:-1].strip()
            lowered = label.lower()
            if lowered.startswith("letra de") or lowered.startswith("lyrics"):
                continue
            current_section = label
            pending_section_start = True
            continue

        items.append(
            {
                "text": line,
                "section": current_section,
                "sectionStart": pending_section_start,
            }
        )
        pending_section_start = False

    return items


def _is_valid_cover_url(url: str | None) -> bool:
    if not url or not url.startswith(("http://", "https://")):
        return False
    lowered = url.lower()
    if any(bad in lowered for bad in ("default_cover_image", "genius_logo", "apple-touch-icon", "favicon")):
        return False
    return True


def _extract_cover_url(soup: BeautifulSoup) -> str | None:
    """Extrae la URL de portada del álbum o canción desde metadatos o imágenes de cabecera."""
    for meta_attrs in ({"property": "og:image"}, {"name": "twitter:image"}):
        tag = soup.find("meta", attrs=meta_attrs)
        if tag and _is_valid_cover_url(tag.get("content")):
            return tag["content"]

    for img in soup.find_all("img", src=True):
        classes = " ".join(img.get("class") or []).lower()
        alt = (img.get("alt") or "").lower()
        src = img["src"]
        if any(k in classes or k in alt for k in ("cover", "artwork", "album", "songheader")) and _is_valid_cover_url(src):
            return src
    return None


def _extract_year(soup: BeautifulSoup) -> str | None:
    """Extrae el año de lanzamiento si aparece en JSON-LD o metadatos."""
    for script in soup.find_all("script", type="application/ld+json"):
        raw = script.string or ""
        try:
            data = json.loads(raw)
        except (ValueError, TypeError):
            continue
        items = data if isinstance(data, list) else [data]
        for obj in items:
            if isinstance(obj, dict) and obj.get("datePublished"):
                m = re.search(r"\b(19|20)\d{2}\b", str(obj["datePublished"]))
                if m:
                    return m.group(0)

    for el in soup.select(".metadata_unit-info, [class*='ReleaseDate'], [class*='HeaderBio']"):
        m = re.search(r"\b(19|20)\d{2}\b", el.get_text(" ", strip=True))
        if m:
            return m.group(0)
    return None


def _clean_track_title(raw_title: str) -> str:
    text = re.sub(r"\s+Lyrics$", "", raw_title.strip(), flags=re.IGNORECASE).strip()
    text = re.sub(r"\s*\(Ft\.[^)]+\)$", "", text, flags=re.IGNORECASE).strip()
    return text


def parse_album_page(html: str, album_url: str = "") -> dict:
    """Extrae título, artista, año, portada y lista ordenada de pistas de una página de álbum de Genius."""
    if not html:
        return {"artist": "", "title": "", "year": None, "coverUrl": None, "tracks": []}

    soup = BeautifulSoup(html, "html.parser")

    title = ""
    artist = ""

    title_el = soup.select_one(".header_with_cover_art-primary_info-title") or soup.find("h1")
    if title_el:
        title = title_el.get_text(" ", strip=True)

    artist_el = soup.select_one(".header_with_cover_art-primary_info-primary_artist")
    if artist_el:
        artist = artist_el.get_text(" ", strip=True)

    if not artist or not title:
        og_title = soup.find("meta", attrs={"property": "og:title"})
        og_val = (og_title.get("content") or "").strip() if og_title else ""
        # Formato habitual: "Album by Artist"
        m = re.match(r"^(.+?)\s+by\s+(.+?)(?:\s*\|\s*Genius.*)?$", og_val, flags=re.IGNORECASE)
        if m:
            title = title or m.group(1).strip()
            artist = artist or m.group(2).strip()

    if (not artist or not title) and album_url:
        parts = [p for p in urlparse(album_url).path.split("/") if p]
        if len(parts) >= 3 and parts[0] == "albums":
            artist = artist or parts[1].replace("-", " ")
            title = title or parts[2].replace("-", " ")

    # Buscar enlaces de canciones dentro del tracklist del álbum primero
    track_anchors = soup.select(".chart_row-content a[href], .album_tracklist a[href], [class*='Tracklist'] a[href]")
    if not track_anchors:
        track_anchors = soup.find_all("a", href=True)

    tracks: list[dict] = []
    seen_urls: set[str] = set()
    for anchor in track_anchors:
        href = (anchor.get("href") or "").split("?")[0].split("#")[0]
        if "genius.com/" not in href or not href.endswith("-lyrics"):
            continue
        if href in seen_urls:
            continue

        heading = anchor.find("h3") or anchor.find(class_=re.compile(r"title", re.I)) or anchor
        raw_text = heading.get_text(" ", strip=True)
        track_title = _clean_track_title(raw_text)
        if not track_title:
            continue
        seen_urls.add(href)
        tracks.append(
            {
                "number": len(tracks) + 1,
                "title": track_title,
                "geniusUrl": href,
            }
        )

    return {
        "artist": artist,
        "title": title,
        "year": _extract_year(soup),
        "coverUrl": _extract_cover_url(soup),
        "tracks": tracks,
    }


def parse_song_page(html: str, song_url: str = "") -> dict:
    """Extrae metadatos, portada y versos estructurados de una página de canción de Genius."""
    if not html:
        return {
            "artist": "",
            "title": "",
            "year": None,
            "coverUrl": None,
            "rawLyrics": "Error: No se pudo obtener la página.",
            "lines": [],
        }

    soup = BeautifulSoup(html, "html.parser")
    raw_lyrics = parse_html_to_lyrics(html)
    lines = parse_lyrics_to_lines(raw_lyrics)

    title = ""
    artist = ""

    # Intentar selectores modernos y clásicos de Genius
    h1 = soup.find("h1")
    if h1:
        title = h1.get_text(" ", strip=True)

    artist_el = (
        soup.select_one("a[class*='HeaderArtist']")
        or soup.select_one(".header_with_cover_art-primary_info-primary_artist")
        or soup.select_one("[class*='SongHeader'] a[href*='/artists/']")
    )
    if artist_el:
        artist = artist_el.get_text(" ", strip=True)

    if not artist or not title:
        og_title = soup.find("meta", attrs={"property": "og:title"})
        og_val = (og_title.get("content") or "").strip() if og_title else ""
        # Formato habitual: "Artist – Title Lyrics | Genius Lyrics"
        og_clean = re.sub(r"\s+Lyrics(?:\s*\|\s*Genius.*)?$", "", og_val, flags=re.IGNORECASE).strip()
        for sep in (" – ", " — ", " - "):
            if sep in og_clean:
                a_part, t_part = og_clean.split(sep, 1)
                artist = artist or a_part.strip()
                title = title or t_part.strip()
                break

    if (not artist or not title) and song_url:
        slug = urlparse(song_url).path.strip("/").removesuffix("-lyrics")
        if "-" in slug:
            parts = slug.split("-", 1)
            artist = artist or parts[0].replace("-", " ").title()
            title = title or parts[1].replace("-", " ").title()

    return {
        "artist": artist,
        "title": title,
        "year": _extract_year(soup),
        "coverUrl": _extract_cover_url(soup),
        "rawLyrics": raw_lyrics,
        "lines": lines,
    }
