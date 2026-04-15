import sys
import requests
from bs4 import BeautifulSoup
import re

def sanitize_name(name):
    # Genius URLs are usually artist-song-lyrics with special characters replaced by hyphens
    # and all lowercase.
    name = name.lower()
    # Replace special characters with spaces
    name = re.sub(r'[^a-z0-9\s]', '', name)
    # Replace spaces with hyphens
    name = name.replace(' ', '-')
    # Remove double hyphens
    name = re.sub(r'-+', '-', name)
    return name

def get_lyrics(artist, song):
    artist_sanitized = sanitize_name(artist)
    song_sanitized = sanitize_name(song)
    
    # Capitalize first letter for consistency with Genius URL pattern
    # Actually, Genius often uses all lowercase or specific capitalization.
    # Let's try to capitalize the first letter of each part, which is common.
    artist_url = artist_sanitized.capitalize()
    song_url = song_sanitized.capitalize()
    
    url = f"https://genius.com/{artist_url}-{song_url}-lyrics"
    print(f"Buscando en: {url}")
    
    headers = {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36'
    }
    
    response = requests.get(url, headers=headers)
    
    if response.status_code != 200:
        # Try all lowercase version
        url = f"https://genius.com/{artist_sanitized}-{song_sanitized}-lyrics"
        print(f"Reintentando en: {url}")
        response = requests.get(url, headers=headers)
        
    if response.status_code != 200:
        return f"Error: No se pudo encontrar la canción (Status: {response.status_code})"
    
    soup = BeautifulSoup(response.text, 'html.parser')
    
    # Intentar encontrar todos los contenedores de letras (Genius usa varios para separar secciones)
    lyrics_containers = soup.find_all('div', {'data-lyrics-container': 'true'})
    
    if not lyrics_containers:
        # Algunos temas viejos o con layouts distintos
        lyrics_div = soup.find('div', class_='lyrics')
        if lyrics_div:
            return lyrics_div.get_text(strip=True)
        return "Error: No se pudieron extraer las letras de la página."
    
    lyrics_parts = []
    for container in lyrics_containers:
        # Extraer texto preservando saltos de línea
        text = container.get_text(separator='\n')
        # Limpiar un poco si hay basura al inicio/final del contenedor
        lyrics_parts.append(text.strip())
        
    full_lyrics = "\n\n".join(lyrics_parts)
    
    # Limpieza proactiva de metadatos comunes al inicio
    # Genius a veces incluye "Contributors", "Translations", "[Artist] Lyrics", etc.
    forbidden_words = ["Contributors", "Translations", "Lyrics", "Read More", "Español", "Deutsch", "Türkçe", "Français", "Italiano", "Português", "Русский"]
    lines = full_lyrics.split('\n')
    cleaned_lines = []
    skip_header = True
    
    for line in lines:
        if skip_header:
            # Si encontramos algo que parece ser el inicio de las letras (un corchete o texto normal largo)
            # dejamos de saltar.
            if line.startswith('[') or (len(line) > 0 and not any(word in line for word in forbidden_words)):
                skip_header = False
                cleaned_lines.append(line)
        else:
            cleaned_lines.append(line)
            
    return "\n".join(cleaned_lines).strip()

if __name__ == "__main__":
    if len(sys.argv) < 3:
        print("Uso: python scraper.py \"Nombre Artista\" \"Nombre Cancion\"")
        sys.exit(1)
        
    artist = sys.argv[1]
    song = sys.argv[2]
    
    lyrics = get_lyrics(artist, song)
    print("\n" + "="*40)
    print(f"LETRA DE: {artist} - {song}")
    print("="*40 + "\n")
    print(lyrics)
