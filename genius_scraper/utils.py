import re

def sanitize_name(name: str) -> str:
    """Limpia el nombre para la URL de Genius."""
    name = name.lower()
    name = re.sub(r'[^a-z0-9\s]', '', name)
    name = name.replace(' ', '-')
    return re.sub(r'-+', '-', name)

def build_genius_url(artist: str, song: str, capitalize: bool = True) -> str:
    """Construye la URL de Genius (con o sin capitalización)."""
    artist_s = sanitize_name(artist)
    song_s = sanitize_name(song)
    
    if capitalize:
        artist_s, song_s = artist_s.capitalize(), song_s.capitalize()
        
    return f"https://genius.com/{artist_s}-{song_s}-lyrics"
