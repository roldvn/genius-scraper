# Stichos

<img src="docs/banner.png" alt="Stichos — Letras sincronizadas con audio" width="100%">

Biblioteca local de letras y reproductor tipo teleprompter. Importa álbumes y canciones, descarga el audio con `yt-dlp` y sincroniza la letra con Whisper (`Groq`, `OpenAI` o local). Incluye editor de letras y tiempos, comparador con Genius y generador de historias verticales.

## Capturas

| Biblioteca | Reproductor |
| --- | --- |
| ![Biblioteca](docs/screenshots/library.png) | ![Reproductor](docs/screenshots/player.png) |

![Editor de letra y tiempos](docs/screenshots/editor.png)

## Funciones

- Importación desde Genius, Spotify, SoundCloud, YouTube o un archivo de audio local.
- Biblioteca con portadas, búsqueda y filtros.
- Reproductor con letra sincronizada, modo teleprompter y marcas de tiempo por palabra.
- Transcripción con Whisper y reajuste de tiempos usando la letra ya corregida.
- Editor de metadatos, portada, letra, diff contra Genius y estudio de tiempos.
- Historias 9:16 para compartir con audio y texto.
- PWA instalable.

## Requisitos

- Python 3.12+ y [uv](https://docs.astral.sh/uv/)
- `ffmpeg`
- Opcional: `node` para que `yt-dlp` resuelva vídeos de YouTube
- Una API key de Groq u OpenAI, o Whisper en local con `faster-whisper`

## Inicio rápido

```bash
git clone https://github.com/roldvn/stichos.git
cd stichos
uv sync
uv run server.py
```

Abre <http://127.0.0.1:8001>.

## Configuración

Los ajustes se guardan en `library/settings.json` desde la pantalla de Ajustes. También puedes definir las claves en `.env`:

```bash
GROQ_API_KEY=...
OPENAI_API_KEY=...
SPOTIFY_CLIENT_ID=...
SPOTIFY_CLIENT_SECRET=...
```

Sin claves de Whisper la biblioteca y el reproductor funcionan, pero la sincronización automática no.

Para Whisper local:

```bash
uv add faster-whisper
```

## CLI

```bash
uv run cli.py serve --port 8001
uv run cli.py list
uv run cli.py add-album --artist "Artista" --title "Álbum" --sync
uv run cli.py add-song --artist "Artista" --title "Canción" --sync
uv run cli.py sync <item_id> --track 1
uv run cli.py backfill-words
```

## Datos

`library/` contiene la configuración, los audios descargados y los metadatos de la biblioteca. Está excluido de Git.

## Releases

Las versiones se publican en [GitHub Releases](https://github.com/roldvn/stichos/releases).
