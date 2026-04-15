from bs4 import BeautifulSoup

FORBIDDEN_WORDS = [
    "Contributors", "Translations", "Lyrics", "Read More", 
    "Español", "Deutsch", "Türkçe", "Français", "Italiano", 
    "Português", "Русский"
]

def get_lyrics_containers(soup: BeautifulSoup) -> list:
    """Obtiene los contenedores de letras (div con data-lyrics-container='true')."""
    return soup.find_all('div', {'data-lyrics-container': 'true'})

def is_lyrics_start(line: str, forbidden: list[str]) -> bool:
    """Determina si una línea es el comienzo de la letra real."""
    if line.startswith('['):
        return True
    return len(line) > 0 and not any(word in line for word in forbidden)

def clean_metadata_headers(raw_lyrics: str, forbidden: list[str]) -> str:
    """Limpia la cabecera de metadatos (contribuidores, traducciones, etc)."""
    lines = raw_lyrics.split('\n')
    cleaned = []
    skip = True
    for line in lines:
        if skip and is_lyrics_start(line, forbidden):
            skip = False
        if not skip:
            cleaned.append(line)
    return "\n".join(cleaned).strip()

def parse_html_to_lyrics(html: str) -> str:
    """Convierte el HTML bruto en una cadena de texto con la letra limpia."""
    if not html: return "Error: No se pudo obtener la página."
    
    soup = BeautifulSoup(html, 'html.parser')
    containers = get_lyrics_containers(soup)
    
    if not containers:
        return "Error: No se encontraron contenedores de letras."
    
    parts = [c.get_text(separator='\n').strip() for c in containers]
    return clean_metadata_headers("\n\n".join(parts), FORBIDDEN_WORDS)
