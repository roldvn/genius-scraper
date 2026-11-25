# Genius Scraper — Biblioteca & Teleprompter

Aplicación web local y CLI para importar álbumes y canciones desde **Genius** (con portada, tracklist y letras) y sincronizarlos opcionalmente con su audio mediante **yt-dlp**, **ffmpeg** y **Groq Whisper** (`whisper-large-v3`).

## Requisitos

- Python 3.12+ y [uv](https://docs.astral.sh/uv/)
- `ffmpeg` y `node` (para `yt-dlp` y extracción de audio)
- Variable `GROQ_API_KEY` en `.env` (opcional; necesaria solo para sincronizar audio automáticamente)

## Uso (Aplicación Web)

```bash
uv run server.py
# o usando la CLI:
uv run cli.py serve --port 8001
```

Abre `http://127.0.0.1:8001` en el navegador:

- **Biblioteca**: visualiza álbumes y canciones con sus portadas, filtra por tipo o texto, lanza sincronizaciones o elimina elementos.
- **+ Añadir**: busca directamente en Genius (álbumes o canciones) o pega una URL de Genius / indica artista y título.
- **Teleprompter**: reproducción sincronizada con el audio (`Espacio`), calibración manual (`[` / `]`), cambio entre modo teleprompter y letra completa (`V`), y selector de pistas (`L`).

## Uso (CLI)

```bash
# Listar elementos en la biblioteca
uv run cli.py list

# Añadir un álbum (solo letras y portada, o con --sync para audio)
uv run cli.py add-album --artist "Artista" --title "Álbum"
uv run cli.py add-album --url "https://genius.com/albums/..." --sync

# Añadir una canción suelta
uv run cli.py add-song --artist "Artista" --title "Canción" --sync

# Sincronizar un ítem ya guardado
uv run cli.py sync <item_id> --only-unsynced
uv run cli.py sync <item_id> --track 1

# Obtener rápidamente una letra en consola
uv run main.py "Artista" "Canción"
```
