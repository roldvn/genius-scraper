import argparse
from contextlib import asynccontextmanager
from pathlib import Path

import uvicorn
from fastapi import Body, FastAPI, File, Form, HTTPException, Query, Response, UploadFile
from fastapi.responses import FileResponse
from starlette.concurrency import run_in_threadpool
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from genius_scraper.client import search_genius
from genius_scraper.covers import clear_spotify_token_cache
from genius_scraper.importers import add_from_local_audio, import_from_url
from genius_scraper.jobs import job_manager
from genius_scraper.llm import format_lyrics_with_groq
from genius_scraper.media_search import search_media
from genius_scraper.share import create_story_video
from genius_scraper.library import (
    add_album,
    add_song,
    delete_item,
    delete_item_cover,
    delete_track_audio,
    delete_track_from_item,
    get_item,
    get_track_genius_diff,
    list_items,
    lines_to_raw_text,
    migrate_legacy_angel_mercado,
    refresh_item_cover,
    refresh_track_genius_lyrics,
    resolve_media_path,
    revert_track_to_genius,
    save_track_timed_lines,
    save_uploaded_cover,
    update_item_metadata,
    update_track_lyrics,
    validate_item_id,
)
from genius_scraper.settings import (
    get_public_settings,
    is_transcription_configured,
    load_settings,
    save_settings,
)
from genius_scraper.sync import (
    sync_item_all,
    sync_item_track,
    test_whisper_backend,
    transcribe_item_track_draft,
)

BASE_DIR = Path(__file__).resolve().parent
WEB_DIR = BASE_DIR / "web"


@asynccontextmanager
async def lifespan(_app: FastAPI):
    migrate_legacy_angel_mercado(fetch_cover=False)
    yield


app = FastAPI(title="Genius Scraper — Biblioteca", lifespan=lifespan)
app.mount("/static", StaticFiles(directory=str(WEB_DIR)), name="static")


@app.middleware("http")
async def no_cache_app_shell(request, call_next):
    """Evita que el navegador sirva CSS/JS/HTML viejos tras un cambio."""
    response = await call_next(request)
    if request.url.path.startswith("/static/") or request.url.path == "/":
        response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
        response.headers["Pragma"] = "no-cache"
        response.headers["Expires"] = "0"
    return response


class AddAlbumRequest(BaseModel):
    url: str | None = None
    artist: str | None = None
    title: str | None = None
    syncAudio: bool = False


class AddSongRequest(BaseModel):
    url: str | None = None
    artist: str | None = None
    title: str | None = None
    youtubeUrl: str | None = None
    syncAudio: bool = False


class SyncItemRequest(BaseModel):
    trackNumber: int | None = None
    youtubeUrl: str | None = None
    onlyUnsynced: bool = False
    forceDownload: bool = False
    forceTranscribe: bool = False


class TrackTitlePatch(BaseModel):
    number: int
    title: str


class UpdateItemRequest(BaseModel):
    artist: str | None = None
    title: str | None = None
    year: str | None = None
    tracks: list[TrackTitlePatch] | None = None


class RefreshCoverRequest(BaseModel):
    source: str | None = None


class UpdateLyricsRequest(BaseModel):
    rawText: str = ""


class TimedLinesRequest(BaseModel):
    lines: list[dict] = []


class TranscribeTrackRequest(BaseModel):
    youtubeUrl: str | None = None
    forceTranscribe: bool = False


class FormatLyricsRequest(BaseModel):
    rawText: str | None = None


class ImportUrlRequest(BaseModel):
    url: str
    artist: str | None = None
    title: str | None = None
    syncAudio: bool = False
    tryGenius: bool = True
    transcribeIfMissing: bool = True


@app.get("/", include_in_schema=False)
def serve_index() -> FileResponse:
    return FileResponse(WEB_DIR / "index.html")


@app.get("/media/{item_id}/{filepath:path}", include_in_schema=False)
def serve_media(item_id: str, filepath: str) -> FileResponse:
    resolved = resolve_media_path(item_id, filepath)
    if resolved is None:
        raise HTTPException(status_code=404, detail="Archivo multimedia no encontrado.")
    return FileResponse(resolved)


@app.get("/api/library")
def api_library() -> dict:
    settings = load_settings()
    ready, label, _ = is_transcription_configured(settings)
    return {
        "items": list_items(),
        "groqConfigured": ready,
        "syncReady": ready,
        "syncProviderLabel": label,
        "playerSettings": settings.get("player") or {},
    }


@app.get("/api/settings")
def api_get_settings() -> dict:
    return get_public_settings()


@app.put("/api/settings")
def api_update_settings(body: dict = Body(...)) -> dict:
    save_settings(body)
    clear_spotify_token_cache()
    return get_public_settings()


@app.post("/api/settings/test-whisper")
def api_test_whisper(body: dict | None = Body(default=None)) -> dict:
    return test_whisper_backend(body)


@app.get("/api/items/{item_id}")
def api_get_item(item_id: str) -> dict:
    try:
        validate_item_id(item_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    item = get_item(item_id)
    if item is None:
        raise HTTPException(status_code=404, detail="Ítem no encontrado.")
    return item


@app.delete("/api/items/{item_id}")
def api_delete_item(item_id: str) -> dict:
    try:
        validate_item_id(item_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    deleted = delete_item(item_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Ítem no encontrado.")
    return {"deleted": True, "id": item_id}


@app.patch("/api/items/{item_id}")
def api_update_item(item_id: str, body: UpdateItemRequest) -> dict:
    try:
        validate_item_id(item_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    track_map = {t.number: t.title for t in body.tracks} if body.tracks else None
    try:
        return update_item_metadata(
            item_id=item_id,
            artist=body.artist,
            title=body.title,
            year=body.year,
            track_titles=track_map,
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.post("/api/items/{item_id}/cover")
async def api_upload_cover(item_id: str, file: UploadFile = File(...)) -> dict:
    try:
        validate_item_id(item_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    content = await file.read()
    try:
        return save_uploaded_cover(
            item_id=item_id,
            content=content,
            content_type=file.content_type or "",
            filename=file.filename or "",
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/items/{item_id}/cover/refresh")
def api_refresh_cover(item_id: str, body: RefreshCoverRequest | None = Body(default=None)) -> dict:
    try:
        validate_item_id(item_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    try:
        return refresh_item_cover(item_id, source=body.source if body else None)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.put("/api/items/{item_id}/tracks/{track_number}/lyrics")
def api_update_track_lyrics(item_id: str, track_number: int, body: UpdateLyricsRequest) -> dict:
    try:
        validate_item_id(item_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    try:
        return update_track_lyrics(item_id, track_number, body.rawText)
    except (KeyError, LookupError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.get("/api/items/{item_id}/tracks/{track_number}/diff")
def api_get_track_diff(item_id: str, track_number: int) -> dict:
    try:
        validate_item_id(item_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    try:
        return get_track_genius_diff(item_id, track_number)
    except (KeyError, LookupError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.post("/api/items/{item_id}/tracks/{track_number}/genius-refresh")
def api_refresh_track_genius(item_id: str, track_number: int) -> dict:
    try:
        validate_item_id(item_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    try:
        return refresh_track_genius_lyrics(item_id, track_number)
    except (KeyError, LookupError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/items/{item_id}/tracks/{track_number}/revert-genius")
def api_revert_track_genius(item_id: str, track_number: int) -> dict:
    try:
        validate_item_id(item_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    try:
        return revert_track_to_genius(item_id, track_number)
    except (KeyError, LookupError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.delete("/api/items/{item_id}/cover")
def api_delete_cover(item_id: str) -> dict:
    try:
        validate_item_id(item_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    try:
        return delete_item_cover(item_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.delete("/api/items/{item_id}/tracks/{track_number}")
def api_delete_track(item_id: str, track_number: int) -> dict:
    try:
        validate_item_id(item_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    try:
        return delete_track_from_item(item_id, track_number)
    except (KeyError, LookupError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.delete("/api/items/{item_id}/tracks/{track_number}/audio")
def api_delete_track_audio(item_id: str, track_number: int) -> dict:
    try:
        validate_item_id(item_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    try:
        return delete_track_audio(item_id, track_number)
    except (KeyError, LookupError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.put("/api/items/{item_id}/tracks/{track_number}/timed-lines")
def api_save_timed_lines(item_id: str, track_number: int, body: TimedLinesRequest) -> dict:
    try:
        validate_item_id(item_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    try:
        return save_track_timed_lines(item_id, track_number, body.lines)
    except (KeyError, LookupError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.post("/api/items/{item_id}/tracks/{track_number}/format-lyrics")
def api_format_lyrics(
    item_id: str,
    track_number: int,
    body: FormatLyricsRequest | None = Body(default=None),
) -> dict:
    try:
        validate_item_id(item_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    item = get_item(item_id)
    if item is None:
        raise HTTPException(status_code=404, detail="Ítem no encontrado.")
    track = next((t for t in item.get("tracks", []) if t.get("number") == track_number), None)
    if not track:
        raise HTTPException(status_code=404, detail=f"Pista {track_number} no encontrada.")

    raw_text = ((body.rawText if body else None) or "").strip()
    if not raw_text:
        raw_text = lines_to_raw_text(track.get("lines") or [])
    if not raw_text.strip():
        raise HTTPException(status_code=400, detail="No hay letra para formatear.")

    try:
        formatted = format_lyrics_with_groq(
            raw_text,
            artist=item.get("artist") or "",
            title=track.get("title") or "",
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return {"formatted": formatted}


@app.post("/api/items/{item_id}/tracks/{track_number}/share/video")
async def api_share_video(
    item_id: str,
    track_number: int,
    image: UploadFile = File(...),
    start: float = Form(0.0),
    duration: float = Form(15.0),
    width: int = Form(1080),
    height: int = Form(1920),
) -> Response:
    try:
        validate_item_id(item_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if (image.content_type or "").lower() not in {"image/png", "image/jpeg", "image/webp"}:
        raise HTTPException(
            status_code=400,
            detail="Formato de imagen no soportado (usa PNG, JPEG o WebP).",
        )
    image_bytes = await image.read()
    try:
        video = await run_in_threadpool(
            create_story_video,
            item_id,
            track_number,
            image_bytes,
            start,
            duration,
            width,
            height,
        )
    except (KeyError, LookupError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return Response(
        content=video,
        media_type="video/mp4",
        headers={
            "Content-Disposition": 'attachment; filename="story.mp4"',
            "Cache-Control": "no-store",
        },
    )


@app.post("/api/items/{item_id}/tracks/{track_number}/transcribe", status_code=202)
def api_transcribe_track(item_id: str, track_number: int, body: TranscribeTrackRequest | None = Body(default=None)) -> dict:
    try:
        validate_item_id(item_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    item = get_item(item_id)
    if item is None:
        raise HTTPException(status_code=404, detail="Ítem no encontrado.")
    track = next((t for t in item["tracks"] if t.get("number") == track_number), None)
    if not track:
        raise HTTPException(status_code=404, detail=f"Pista {track_number} no encontrada.")
    ready, _, reason = is_transcription_configured()
    if not ready:
        raise HTTPException(status_code=400, detail=reason)

    req = body or TranscribeTrackRequest()

    def _task(progress_cb):
        transcribe_item_track_draft(
            item_id=item_id,
            track_number=track_number,
            explicit_url=req.youtubeUrl,
            force_transcribe=req.forceTranscribe,
            progress_cb=progress_cb,
        )
        return {"id": item_id}

    job = job_manager.submit(
        "transcribe",
        f"Transcribir: {track['title']}",
        _task,
        item_id=item_id,
        artist=item.get("artist"),
        album=item.get("title"),
    )
    return {"jobId": job["id"], "job": job}


@app.post("/api/items/import-url", status_code=202)
def api_import_url(body: ImportUrlRequest) -> dict:
    url = (body.url or "").strip()
    if not url:
        raise HTTPException(status_code=400, detail="Indica una URL válida.")

    label = body.title or url
    if body.artist and body.title:
        label = f"{body.artist} — {body.title}"

    def _task(progress_cb):
        return import_from_url(
            url=url,
            artist=body.artist,
            title=body.title,
            sync_audio=body.syncAudio,
            try_genius=body.tryGenius,
            transcribe_if_missing=body.transcribeIfMissing,
            progress_cb=progress_cb,
        )

    job = job_manager.submit(
        "import_url", label, _task, artist=body.artist, album=body.title
    )
    return {"jobId": job["id"], "job": job}


@app.post("/api/items/upload-audio")
async def api_upload_audio(
    audio: UploadFile = File(...),
    artist: str = Form(...),
    title: str = Form(...),
    transcribe: bool = Form(False),
    cover: UploadFile | None = File(default=None),
) -> dict:
    audio_bytes = await audio.read()
    cover_bytes = await cover.read() if cover is not None else None
    try:
        item = add_from_local_audio(
            audio_bytes=audio_bytes,
            filename=audio.filename or "audio.mp3",
            artist=artist,
            title=title,
            cover_bytes=cover_bytes,
            cover_content_type=(cover.content_type or "") if cover is not None else "",
            cover_filename=(cover.filename or "") if cover is not None else "",
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    if transcribe:
        ready, _, _ = is_transcription_configured()
        if ready:
            def _task(progress_cb):
                transcribe_item_track_draft(
                    item_id=item["id"],
                    track_number=1,
                    progress_cb=progress_cb,
                )
                return {"id": item["id"]}

            job = job_manager.submit(
                "transcribe",
                f"Transcribir: {item['title']}",
                _task,
                item_id=item["id"],
                artist=item.get("artist"),
                album=item.get("title"),
            )
            return {"item": item, "jobId": job["id"], "job": job}

    return {"item": item}


@app.get("/api/search")
def api_search(
    q: str = Query("", min_length=1),
    type: str = Query("all", pattern="^(all|album|song)$"),
) -> dict:
    return {"results": search_genius(q, kind=type, limit=12)}


@app.get("/api/search/media")
def api_search_media(
    q: str = Query("", min_length=1),
    source: str = Query("soundcloud", pattern="^(soundcloud|youtube)$"),
    limit: int = Query(20, ge=1, le=30),
) -> dict:
    try:
        return {"results": search_media(q, source=source, limit=limit)}
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@app.post("/api/items/album", status_code=202)
def api_add_album(body: AddAlbumRequest) -> dict:
    if not body.url and not (body.artist and body.title) and not body.title:
        raise HTTPException(status_code=400, detail="Indica una URL de Genius o artista y título.")

    label = body.title or body.url or "Álbum"
    if body.artist and body.title:
        label = f"{body.artist} — {body.title}"

    def _task(progress_cb):
        return add_album(
            url=body.url,
            artist=body.artist,
            title=body.title,
            sync_audio=body.syncAudio,
            progress_cb=progress_cb,
        )

    job = job_manager.submit(
        "add_album", label, _task, artist=body.artist, album=body.title
    )
    return {"jobId": job["id"], "job": job}


@app.post("/api/items/song", status_code=202)
def api_add_song(body: AddSongRequest) -> dict:
    if not body.url and not (body.artist and body.title) and not body.title:
        raise HTTPException(status_code=400, detail="Indica una URL de Genius o artista y título.")

    label = body.title or body.url or "Canción"
    if body.artist and body.title:
        label = f"{body.artist} — {body.title}"

    def _task(progress_cb):
        return add_song(
            url=body.url,
            artist=body.artist,
            title=body.title,
            youtube_url=body.youtubeUrl,
            sync_audio=body.syncAudio,
            progress_cb=progress_cb,
        )

    job = job_manager.submit(
        "add_song", label, _task, artist=body.artist, album=body.title
    )
    return {"jobId": job["id"], "job": job}


@app.post("/api/items/{item_id}/sync", status_code=202)
def api_sync_item(item_id: str, body: SyncItemRequest) -> dict:
    try:
        validate_item_id(item_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    item = get_item(item_id)
    if item is None:
        raise HTTPException(status_code=404, detail="Ítem no encontrado.")

    ready, _, reason = is_transcription_configured()
    if not ready:
        raise HTTPException(status_code=400, detail=reason)

    if body.trackNumber is not None:
        track = next((t for t in item["tracks"] if t.get("number") == body.trackNumber), None)
        if not track:
            raise HTTPException(status_code=404, detail=f"Pista {body.trackNumber} no encontrada.")
        label = f"Sync: {track['title']}"

        def _task(progress_cb):
            sync_item_track(
                item_id=item_id,
                track_number=body.trackNumber,
                explicit_url=body.youtubeUrl,
                force_download=body.forceDownload,
                force_transcribe=body.forceTranscribe,
                progress_cb=progress_cb,
            )
            return {"id": item_id}
    else:
        label = f"Sync canción: {item['title']}" if item.get("type") == "song" else f"Sync álbum: {item['title']}"

        def _task(progress_cb):
            result = sync_item_all(
                item_id=item_id,
                only_unsynced=body.onlyUnsynced,
                force_download=body.forceDownload,
                force_transcribe=body.forceTranscribe,
                progress_cb=progress_cb,
            )
            errors = result.get("errors") or []
            if errors:
                detail = "; ".join(
                    f"pista {e.get('track')} ({e.get('title')}): {e.get('error')}"
                    for e in errors
                )
                return {"id": item_id, "job_status": "error", "job_detail": detail}
            return {"id": item_id}

    job = job_manager.submit(
        "sync",
        label,
        _task,
        item_id=item_id,
        artist=item.get("artist"),
        album=item.get("title"),
    )
    return {"jobId": job["id"], "job": job}


@app.get("/api/jobs")
def api_list_jobs() -> dict:
    return {"jobs": job_manager.list_jobs()}


@app.get("/api/runs")
def api_list_runs(limit: int = Query(200, ge=1, le=1000)) -> dict:
    runs = job_manager.list_runs(limit=limit)
    cache: dict[str, dict | None] = {}
    for run in runs:
        if run.get("artist") and run.get("album"):
            continue
        item_id = run.get("itemId")
        if not item_id:
            continue
        if item_id not in cache:
            try:
                cache[item_id] = get_item(item_id)
            except Exception:  # noqa: BLE001
                cache[item_id] = None
        item = cache[item_id]
        if not item:
            continue
        run["artist"] = run.get("artist") or item.get("artist")
        run["album"] = run.get("album") or item.get("title")
        run["itemTitle"] = item.get("title")
    return {"runs": runs}


@app.delete("/api/runs")
def api_clear_runs() -> dict:
    job_manager.clear_history()
    return {"ok": True}


@app.get("/api/jobs/{job_id}")
def api_get_job(job_id: str) -> dict:
    job = job_manager.get_job(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Trabajo no encontrado.")
    return job


def run_server(host: str = "0.0.0.0", port: int = 8001, reload: bool = False) -> None:
    uvicorn.run("server:app", host=host, port=port, reload=reload)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Inicia el servidor web de la biblioteca.")
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--port", type=int, default=8001)
    parser.add_argument("--reload", action="store_true")
    args = parser.parse_args()
    run_server(host=args.host, port=args.port, reload=args.reload)
