import requests

DEFAULT_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36'
}

def fetch_html(url: str, headers: dict = DEFAULT_HEADERS) -> str:
    """Realiza la petición HTTP y devuelve el HTML de la página."""
    response = requests.get(url, headers=headers)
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
