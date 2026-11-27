# Handoff del Proyecto — Fonoteca / Genius Scraper

Documento de traspaso para continuar el desarrollo del proyecto. Resume la arquitectura actual, el historial de fases completadas con sus commits, la estructura de archivos, las tareas pendientes / backlog y las reglas operativas.

---

## 1. Resumen del estado actual

- **Rama y estado de Git**: `main` (árbol limpio, **9 commits locales** por delante de `origin/main`).
- **Arranque del servidor web y API**:
  ```bash
  uv run server.py --reload
  ```
  Escucha por defecto en `0.0.0.0:8001` (también disponible vía `uv run cli.py serve`).
- **Stack tecnológico**:
  - **Backend**: Python >= 3.12, FastAPI, Uvicorn, `python-multipart`, `requests`, `beautifulsoup4`, `yt-dlp[default]`, `ffmpeg` (sistema), Whisper multi-backend (`groq`, `openai`, `local`).
  - **Frontend**: SPA en HTML/CSS/Vanilla JS con ES Modules (`web/`), sin build step ni bundler.
  - **Almacenamiento**: Sistema de archivos local bajo `library/` (`library/settings.json` y `library/items/<item_id>/meta.json` + portada + audios). Tanto `library/` como `.env`, `audio/` y `sync_cache/` están ignorados en `.gitignore`.
- **Rutas de la SPA (`web/js/state.js`)**:
  - `#/` — Biblioteca principal (`library.js`)
  - `#/item/<id>` y `#/item/<id>/track/<n>` — Reproductor y teleprompter sincronizado (`player.js`)
  - `#/settings` — Configuración a pantalla completa (`settings.js`)
  - `#/edit/<id>` y `#/edit/<id>/track/<n>` — Editor de ítem, portada, letras y comparador con Genius (`editor.js`)
  - `#/transcribe/<id>/track/<n>` — Estudio de transcripción y sincronización manual/asistida (`transcribe.js`)

---

## 2. Mapa de archivos del proyecto

### Raíz y entrada
- `server.py` — Servidor FastAPI (`0.0.0.0:8001`), sirve `web/index.html`, `/static`, `/media/{item_id}/{filepath}` (con soporte HTTP `Range`) y toda la API REST `/api/*`.
- `cli.py` — CLI (`serve`, `list`, `add-album`, `add-song`, `sync`, `migrate`).
- `main.py` — Punto de entrada heredado del scraper original.
- `sync_track.py` — Script heredado/auxiliar de sincronización de pista.
- `pyproject.toml` / `uv.lock` — Dependencias y configuración Python (`>=3.12`).
- `.gitignore` — Ignora `.env`, `audio/`, `sync_cache/`, `library/`.
- `README.md` — Documentación general del repositorio.

### Paquete backend (`genius_scraper/`)
- `__init__.py` — Exportaciones del paquete.
- `client.py` — Cliente HTTP y búsquedas/descargas contra Genius.
- `parser.py` — Parseo de páginas y letras de Genius.
- `utils.py` — Utilidades comunes (normalización, slugs, etc.).
- `library.py` — Gestión en disco de `library/items/<id>/meta.json`, CRUD de ítems/pistas, preservación de timestamps al editar letras (`preserve_timestamps_on_edit`), diff lado a lado (`compute_lyrics_diff`), subida/borrado/refresco de portadas, borrado de audio/pista, guardado de líneas con tiempos (`save_track_timed_lines`) y snapshot `geniusLines`.
- `covers.py` — Resolución y descarga de carátulas con prioridad: Spotify oEmbed → Spotify Web API → Deezer HD (`1000x1000`, sin API key) → Genius.
- `importers.py` — Detección de fuente (`detect_media_source`), parseo de Spotify (`parse_spotify_url` vía `__NEXT_DATA__` de embed público, `add_from_spotify`), soporte yt-dlp para SoundCloud/YouTube/URLs (`probe_ytdlp_url`, `add_from_media_url`), subida de audio local (`add_from_local_audio`) e importador unificado (`import_from_url`).
- `sync.py` — Transcripción Whisper multi-backend (`transcribe_audio`, `test_whisper_backend`), alineamiento DP con refinamiento en 2 pasadas (`sync_item_track`, `sync_item_all`) y generación de borradores desde Whisper (`whisper_response_to_draft_lines`, `transcribe_item_track_draft`).
- `settings.py` — Persistencia de ajustes en `library/settings.json`: proveedor Whisper (`groq`, `openai`, `local`), fuente de portadas (`auto`, `spotify`, `deezer`, `genius`), calidad de audio (`128K`, `192K`, `320K`), preferencias del reproductor (`defaultOffset`, `autoAdvance`, `defaultFullMode`) y enmascarado de secretos en API.
- `jobs.py` — Cola/estado de trabajos en segundo plano (`/api/jobs`, `/api/jobs/{id}`).

### Frontend (`web/`)
- `web/index.html` — Cascarón HTML de la SPA.
- `web/css/`:
  - `tokens.css` — Variables de diseño, paleta, tipografía y radios redondeados.
  - `library.css` — Estilos de la vista biblioteca y barra superior.
  - `player.css` — Estilos del teleprompter y reproductor dock con carátula.
  - `modal.css` — Estilos de modales (añadir/importar contenido).
  - `settings.css` — Estilos de la vista de configuración a pantalla completa.
  - `editor.css` — Estilos del editor y comparador diff de letras.
  - `transcribe.css` — Estilos del estudio de transcripción.
- `web/js/`:
  - `app.js` — Router hash, inicialización y coordinación de vistas.
  - `state.js` — Estado global y parseo/navegación de rutas.
  - `api.js` — Cliente fetch para todos los endpoints `/api/*`.
  - `icons.js` — Iconos SVG reutilizables.
  - `library.js` — Vista de biblioteca y acciones de listado/apertura.
  - `player.js` — Reproductor dock con carátula y teleprompter sincronizado.
  - `settings.js` — Vista de configuración (Whisper, carátulas, audio, reproductor, test de conexión).
  - `editor.js` — Editor de metadatos, portada, letras, comparador lado a lado con Genius y acciones de borrado.
  - `transcribe.js` — Estudio de transcripción (borrador Whisper, edición de versos y marcaje de tiempos).
  - `add-modal.js` — Modal para buscar en Genius, importar URL (Spotify / SoundCloud / YouTube) o subir audio local.

### Endpoints principales en `server.py`
- Biblioteca e ítems: `GET /api/library`, `GET/PATCH/DELETE /api/items/{item_id}`, `GET /api/search`
- Altas e importación: `POST /api/items/album`, `POST /api/items/song`, `POST /api/items/import-url`, `POST /api/items/upload-audio`
- Portadas: `POST/DELETE /api/items/{item_id}/cover`, `POST /api/items/{item_id}/cover/refresh`
- Pistas, audio y letras: `DELETE /api/items/{item_id}/tracks/{n}`, `DELETE /api/items/{item_id}/tracks/{n}/audio`, `PUT /api/items/{item_id}/tracks/{n}/lyrics`, `PUT /api/items/{item_id}/tracks/{n}/timed-lines`, `GET /api/items/{item_id}/tracks/{n}/diff`, `POST /api/items/{item_id}/tracks/{n}/genius-refresh`, `POST /api/items/{item_id}/tracks/{n}/revert-genius`
- Transcripción y sincronización: `POST /api/items/{item_id}/tracks/{n}/transcribe`, `POST /api/items/{item_id}/sync`
- Configuración y trabajos: `GET/PUT /api/settings`, `POST /api/settings/test-whisper`, `GET /api/jobs`, `GET /api/jobs/{id}`

---

## 3. Fases completadas (con commits exactos)

Base heredada en `origin/main`:
- `a0ef04b` — `feat: implementa scraper de genius inicial`
- `794393d` — `refactor: modularización y programación funcional del scraper`

Commits locales realizados en `main`:

### Fase 0 — Base de biblioteca, servidor y aplicación web
- **`2f5dbca`** `chore: actualiza gitignore para biblioteca local y añade dependencias web`
- **`a47a028`** `feat: generaliza scraper, almacenamiento de biblioteca y motor de sincronización`
- **`15c105f`** `feat: añade servidor FastAPI y aplicación web modular de biblioteca y teleprompter`
  - Estandarización del esquema en `library/items/<id>/meta.json`, servidor FastAPI con streaming HTTP `Range` y SPA modular inicial.

### Fase 1 — Rediseño visual, reproductor dock y fuentes de carátulas
- **`c33400d`** `feat: rediseño visual redondeado, reproductor dock con carátula y portadas streaming`
  - UI menos cuadrada y tipografía mejorada en controles/botones.
  - Reproductor dock con miniatura de carátula y controles mejorados.
  - Pipeline de portadas (`covers.py`) priorizando Spotify / Deezer HD sobre Genius.

### Fase 2 — Configuración multi-backend de Whisper y vista dedicada
- **`fa3f019`** `feat: añade apartado de configuración y soporte multi-backend de Whisper`
- **`d8a3196`** `feat: convierte configuración en vista a pantalla completa y limpia los botones de acceso`
  - Pantalla completa `#/settings` con selección de proveedor Whisper (`groq`, `openai`, `local`), API keys, modelos, calidad de audio, fuente de portadas y preferencias del reproductor, además de prueba de conexión (`/api/settings/test-whisper`).

### Fase 3 — Editor de ítems, carátula propia, comparador con Genius y borrado
- **`f26f654`** `feat: añade editor de ítems, subida de portada propia y comparador con Genius`
- **`4abc9ed`** `feat: añade borrado de portada, audio, pistas e ítem desde el editor`
  - Subida de portada personalizada o refresco automático; edición de metadatos y letra preservando timestamps cuando los versos coinciden (`preserve_timestamps_on_edit`).
  - Vista diff lado a lado (`compute_lyrics_diff`) entre letra propia y `geniusLines`, con opción de refrescar desde Genius o revertir a Genius.
  - Acciones de borrado granular: portada, audio de pista, pista individual o ítem completo.

### Fase 4 — Importación multi-fuente y Estudio de Transcripción
- **`5f221ff`** `feat: añade importación desde Spotify, SoundCloud, audio local y estudio de transcripción`
  - Importación desde URLs de Spotify (track/album vía embed `__NEXT_DATA__`), SoundCloud / YouTube (yt-dlp) y subida directa de archivo de audio local.
  - Estudio de transcripción (`#/transcribe/<id>/track/<n>`) para transcribir con Whisper cuando no hay letra en Genius y ajustar manualmente borradores/tiempos.

---

## 4. Lo que falta / Backlog y mejoras pendientes

### 4.1 Rebranding / nombre definitivo y publicación
- Definir con el usuario el nombre final del proyecto (barajaba algo tipo `fonoteca`, `versoteca`, `liner-notes`, `canto`, `ritmoteca`) y actualizar `README.md`, `web/index.html` y `pyproject.toml`.
- Hacer `git push` de los commits locales cuando el usuario dé luz verde explícita.

### 4.2 Pruebas en vivo y robustez de Fase 4
- Probar end-to-end en entorno real:
  - Importación de single y playlist desde SoundCloud.
  - Importación de álbum desde Spotify con pistas que **no** tengan letra en Genius.
  - Subida de archivo local y flujo completo en el Estudio de Transcripción.
- Mejorar la tolerancia a fallos por pista en importaciones de álbumes/playlists (si falla la descarga o búsqueda de una pista concreta, registrar el error en esa pista sin abortar el job completo del álbum).

### 4.3 Mejoras del Estudio de Transcripción (`#/transcribe/<id>/track/<n>`)
- Selector de pista en la cabecera para navegar rápidamente entre pistas dentro de un álbum.
- Resaltado en vivo del verso activo mientras se reproduce el audio.
- Acción para dividir un verso en dos a partir de la posición del cursor.
- Edición directa del tiempo `end` de cada verso (además de `start`).
- Exportación de letra sincronizada a `.lrc` y letra plana a `.txt`.

### 4.4 Mejoras del Reproductor y del Editor
- Permitir reproducir el audio en el reproductor (`player.js`) aunque una pista tenga 0 versos (`lines.length === 0`) y ofrecer enlace directo al Editor / Estudio de Transcripción.
- Permitir añadir nuevas pistas y reordenar pistas en álbumes desde el Editor.
- Acción de actualización masiva de carátulas desde Spotify/Deezer para discos/canciones ya importados en la biblioteca.
- Sustituir `alert()` / `confirm()` nativos del navegador en el frontend por un sistema propio de toasts y modales de confirmación coherentes con `tokens.css`.

### 4.5 Calidad técnica, tests locales y CLI
- Añadir suite de tests automatizados (`pytest`) cubriendo `library.py`, `importers.py`, `sync.py` y endpoints de `server.py` (usando directorios temporales aislados, nunca la biblioteca real).
- Validar el backend local de Whisper con `faster-whisper` en CPU/GPU.
- Actualizar `cli.py` y `README.md` con subcomandos para importación multi-fuente (`import-url` / `upload-audio`) y gestión de configuración (`settings`).

---

## 5. Reglas y precauciones para el siguiente agente

1. **No tocar datos del usuario**: `library/items/` contiene actualmente 7 ítems reales del usuario (`barry-b--vivir-para-siempre`, `bby-demon--detroit`, `bby-demon--lacaraqueescondo`, `bby-demon--viejos-amigos`, `diego-900--angel-mercado`, `guxo--si-el-mundo-fuera-perfecto`, `semon--carino`). No los modifiques ni los borres al probar.
2. **Pruebas limpias**: Si necesitas probar endpoints de creación/edición/borrado contra el servidor, usa ítems temporales dedicados y asegúrate de eliminarlos en un bloque `finally`.
3. **No commitear datos locales ni secretos**: Nunca añadas `library/` ni `.env` al índice de Git (permanecen en `.gitignore`).
4. **Verificación tras cada cambio**:
   - Backend Python: ejecutar compilación sintáctica (`python3 -m py_compile ...` o `uv run python -m py_compile ...`).
   - Frontend JS: comprobar sintaxis de todos los módulos con `node --check web/js/*.js`.
5. **Commits y push**: Mantén commits atómicos por bloque funcional, pero **no ejecutes `git push`** sin confirmación explícita del usuario.
6. **Reinicio del servidor**: Recuerda que el usuario suele lanzar el servidor manualmente (`uv run server.py`); si realiza cambios en Python sin `--reload`, indícale que reinicie el servidor (o que use `--reload`).
