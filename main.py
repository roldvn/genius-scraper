import sys
from genius_scraper.utils import build_genius_url
from genius_scraper.client import try_urls
from genius_scraper.parser import parse_html_to_lyrics

def get_genius_lyrics(artist: str, song: str) -> str:
    """Orquesta la obtención y procesamiento de letras de Genius."""
    urls = [
        build_genius_url(artist, song, capitalize=True),
        build_genius_url(artist, song, capitalize=False)
    ]
    
    print(f"Buscando: {artist} - {song}")
    html = try_urls(urls)
    
    return parse_html_to_lyrics(html)

def main():
    if len(sys.argv) < 3:
        print("Uso: uv run main.py \"Artista\" \"Cancion\"")
        sys.exit(1)
        
    artist, song = sys.argv[1], sys.argv[2]
    lyrics = get_genius_lyrics(artist, song)
    
    print("\n" + "="*40)
    print(f"LETRA DE: {artist} - {song}")
    print("="*40 + "\n")
    print(lyrics)

if __name__ == "__main__":
    main()
