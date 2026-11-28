import difflib
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import unicodedata
from pathlib import Path
from typing import Callable

import requests

from genius_scraper.settings import (
    _deep_merge,
    _sanitize_settings,
    detect_local_whisper,
    get_effective_groq_key,
    get_effective_openai_key,
    is_transcription_configured,
    load_settings,
)
from genius_scraper.utils import sanitize_name

BASE_DIR = Path(__file__).resolve().parent.parent
ITEMS_DIR = BASE_DIR / "library" / "items"

GROQ_API_URL = "https://api.groq.com/openai/v1/audio/transcriptions"
GROQ_MODEL = "whisper-large-v3"
_LOCAL_MODEL_CACHE: dict[tuple[str, str, str, str], object] = {}

# Una canción normal nunca dura 5 horas: por encima de este límite asumimos que
# el resultado de YouTube es un vídeo equivocado (película, directo, mix...).
MAX_TRACK_DURATION_S = 15 * 60.0
MIN_TRACK_DURATION_S = 45.0
YT_SEARCH_MIN_SCORE = 60.0

# Groq/OpenAI rechazan ficheros > 25 MB (HTTP 413). Troceamos por debajo.
MAX_WHISPER_UPLOAD_BYTES = 24 * 1024 * 1024
WHISPER_CHUNK_SECONDS = 10 * 60.0

# Transcripción con cambio de idioma dentro de una misma pista (p. ej. un
# intro hablado en inglés dentro de una canción en español). Whisper detecta
# un único idioma para todo el audio y suele traducir el tramo distinto, así
# que troceamos en ventanas cortas y dejamos que cada una detecte el suyo.
MULTILINGUAL_WINDOW_SECONDS = 12.0
MULTILINGUAL_OVERLAP_SECONDS = 2.0
# Solo aceptamos como idioma secundario el inglés (y el español si la pista
# está mayormente en inglés). Así una detección errónea nunca introduce ruso,
# chino u otro idioma raro.
SECONDARY_SAFE_LANGUAGES = {"en"}

LANGUAGE_NAME_TO_CODE = {
    "spanish": "es",
    "english": "en",
    "french": "fr",
    "portuguese": "pt",
    "italian": "it",
    "german": "de",
    "russian": "ru",
    "japanese": "ja",
    "chinese": "zh",
    "korean": "ko",
    "arabic": "ar",
    "dutch": "nl",
    "polish": "pl",
    "turkish": "tr",
    "ukrainian": "uk",
    "catalan": "ca",
    "galician": "gl",
    "basque": "eu",
}

SPANISH_CONTRACTIONS = {
    "pa": "para",
    "pal": "para",
    "to": "todo",
    "tos": "todos",
    "na": "nada",
    "ta": "esta",
    "toy": "estoy",
    "tas": "estas",
    "vamo": "vamos",
    "vamonos": "vamonos",
    "mira": "mira",
}

SPANISH_MARKERS = {
    "que", "de", "la", "el", "en", "y", "por", "para", "con", "los", "las",
    "una", "uno", "como", "pero", "mas", "mi", "tu", "te", "me", "se", "no",
    "si", "yo", "del", "al", "es", "son", "todo", "nada", "solo", "cuando",
}

ENGLISH_MARKERS = {
    "the", "and", "in", "got", "pretty", "ass", "bitch", "sunshine",
    "night", "ride", "life", "with", "you", "my", "bougie", "yeah", "boy",
    "that", "this", "for", "your", "from", "all", "are", "was", "have",
}

ProgressCallback = Callable[[str, str, int, int], None]


def is_groq_configured() -> bool:
    """Comprueba si el motor de transcripción configurado está listo."""
    ready, _, _ = is_transcription_configured()
    return ready


def load_groq_api_key() -> str:
    """Lee GROQ_API_KEY desde Ajustes, .env o variables de entorno."""
    key, _ = get_effective_groq_key()
    if key:
        return key
    raise RuntimeError("No se encontró GROQ_API_KEY en Ajustes, .env ni en el entorno.")


def format_ts(seconds: float) -> str:
    """Formatea segundos como MM:SS.cc."""
    seconds = max(0.0, seconds)
    mins = int(seconds // 60)
    rem = seconds - mins * 60
    return f"{mins:02d}:{rem:05.2f}"


def strip_accents(text: str) -> str:
    normalized = unicodedata.normalize("NFKD", text)
    return "".join(ch for ch in normalized if not unicodedata.combining(ch))


def language_code(value: str | None) -> str | None:
    """Normaliza el idioma devuelto por Whisper ('Spanish', 'en-US'...) a un código ISO corto."""
    if not value:
        return None
    raw = str(value).strip().lower()
    if not raw:
        return None
    if raw in LANGUAGE_NAME_TO_CODE:
        return LANGUAGE_NAME_TO_CODE[raw]
    return raw[:2]


def normalize_phonetic(token: str) -> str:
    """Normalización fonética tolerante para rap en español e inglés."""
    t = strip_accents(token.lower())
    t = re.sub(r"[^a-z0-9]", "", t)
    if not t:
        return ""
    if t.endswith("ao") and len(t) >= 4:
        t = t[:-2] + "ado"
    t = t.replace("ch", "C")
    t = t.replace("ll", "y")
    t = t.replace("qu", "k")
    t = re.sub(r"c([ei])", r"s\1", t)
    t = re.sub(r"g([ei])", r"j\1", t)
    t = t.replace("z", "s")
    t = t.replace("v", "b")
    t = t.replace("c", "k")
    t = t.replace("h", "")
    t = re.sub(r"(.)\1+", r"\1", t)
    t = t.replace("C", "ch")
    return t


def token_forms(raw_token: str) -> list[str]:
    """Devuelve variantes normalizadas de un token (incluyendo contracciones)."""
    base = strip_accents(raw_token.lower())
    base_clean = re.sub(r"[^a-z0-9]", "", base)
    forms: list[str] = []
    if base_clean:
        forms.append(normalize_phonetic(base_clean))
        if base_clean in SPANISH_CONTRACTIONS:
            forms.append(normalize_phonetic(SPANISH_CONTRACTIONS[base_clean]))
    return [f for f in dict.fromkeys(forms) if f]


def token_similarity(lyric_token: str, whisper_token: str) -> float:
    """Similitud en [0, 1] entre una palabra de la letra y una de Whisper."""
    l_forms = token_forms(lyric_token)
    w_forms = token_forms(whisper_token)
    if not l_forms or not w_forms:
        return 0.0
    best = 0.0
    for lf in l_forms:
        for wf in w_forms:
            if lf == wf:
                return 1.0
            ratio = difflib.SequenceMatcher(None, lf, wf).ratio()
            if ratio > best:
                best = ratio
    return best


def tokenize_lyric_line(text: str) -> list[tuple[str, bool]]:
    """Tokeniza un verso marcando si cada palabra pertenece a un ad-lib entre paréntesis."""
    tokens: list[tuple[str, bool]] = []
    paren_depth = 0
    for part in re.findall(r"\(|\)|[^\s()]+", text):
        if part == "(":
            paren_depth += 1
            continue
        if part == ")":
            paren_depth = max(0, paren_depth - 1)
            continue
        for sub in re.split(r"[-—/]+", part):
            cleaned = re.sub(r"^[^\w]+|[^\w]+$", "", sub, flags=re.UNICODE)
            if cleaned and any(ch.isalnum() for ch in cleaned):
                tokens.append((cleaned, paren_depth > 0))
    return tokens


_TITLE_STOPWORDS = {
    "the", "and", "with", "feat", "ft", "esp", "official", "video", "audio",
    "lyrics", "lyric", "music", "remastered", "version", "single", "album",
    "del", "los", "las", "que", "con", "por", "para", "una", "uno", "como",
}


def _significant_title_tokens(text: str) -> set[str]:
    """Tokens ASCII relevantes del título (ignora stopwords, 'feat' y no-ASCII)."""
    norm = strip_accents((text or "").lower())
    tokens = re.findall(r"[a-z0-9]+", norm)
    return {t for t in tokens if len(t) >= 3 and t not in _TITLE_STOPWORDS}


def title_match_ratio(title: str, cand_title: str) -> float:
    """Proporción de tokens del título que aparecen en el título candidato (0–1)."""
    title_tokens = _significant_title_tokens(title)
    if not title_tokens:
        return 1.0
    cand_tokens = _significant_title_tokens(cand_title)
    return len(title_tokens & cand_tokens) / len(title_tokens)


def _title_variants(title: str) -> list[str]:
    """Genera variantes del título para buscar en YouTube (quita paréntesis, feat, puntuación)."""
    title = (title or "").strip()
    if not title:
        return []
    variants = [title]
    without_parens = re.sub(r"[\(（][^\)）]*[\)）]", " ", title)
    without_parens = re.sub(r"\[[^\]]*\]", " ", without_parens)
    without_parens = re.sub(r"\b(feat\.?|ft\.?|featuring)\b.*$", " ", without_parens, flags=re.I)
    without_parens = re.sub(r"\s+", " ", without_parens).strip(" -–—")
    variants.append(without_parens)
    for group in re.findall(r"[\(（]([^\)）]*)[\)）]", title):
        group = re.sub(r"\b(feat\.?|ft\.?|featuring)\b.*$", " ", group, flags=re.I)
        group = re.sub(r"\s+", " ", group).strip(" -–—")
        if len(group) >= 3:
            variants.append(group)

    out: list[str] = []
    for variant in variants:
        stripped = re.sub(r"[。、,.!?¡¿\"'“”‘’]", " ", variant or "")
        stripped = re.sub(r"\s+", " ", stripped).strip()
        for value in (variant, stripped):
            if value and value.lower() not in {existing.lower() for existing in out}:
                out.append(value)
    return out


def _core_title_match(title: str, cand_title: str) -> float:
    """Coincidencia del núcleo del título (antes del paréntesis), útil con títulos no latinos."""
    core = re.split(r"[\(（]", title or "", 1)[0]
    core = re.sub(r"[。、,.!?¡¿\"'“”‘’]", " ", core)
    core = re.sub(r"\s+", " ", core).strip()
    if not core:
        return 0.0
    candidate = re.sub(r"[。、,.!?¡¿\"'“”‘’]", " ", (cand_title or "").lower())
    candidate = re.sub(r"\s+", " ", candidate).strip()
    if core.lower() in candidate:
        return 1.0
    if not core.isascii():
        compact_core = re.sub(r"\s+", "", core)
        compact_candidate = re.sub(r"\s+", "", candidate)
        if compact_core and compact_core in compact_candidate:
            return 1.0
        return difflib.SequenceMatcher(None, compact_core, compact_candidate).ratio()
    return 0.0


def score_youtube_candidate(entry: dict, artist: str, title: str) -> float:
    """Puntúa resultados de yt-dlp priorizando audio oficial."""
    cand_title = (entry.get("title") or "").lower()
    channel = (entry.get("channel") or entry.get("uploader") or "").lower()
    duration = entry.get("duration") or 0

    title_norm = strip_accents(title.lower())
    cand_norm = strip_accents(cand_title)
    artist_norm = strip_accents(artist.lower())
    artist_compact = re.sub(r"[^a-z0-9]+", "", artist_norm)
    channel_norm = strip_accents(channel)
    channel_compact = re.sub(r"[^a-z0-9]+", "", channel_norm)
    cand_compact = re.sub(r"[^a-z0-9]+", "", cand_norm)
    artist_in_channel = bool(artist_compact) and artist_compact in channel_compact
    artist_in_title = bool(artist_compact) and artist_compact in cand_compact

    if artist_compact and not (artist_in_channel or artist_in_title):
        return -1e9

    match = max(title_match_ratio(title, cand_title), _core_title_match(title, cand_title))
    # Si el candidato no menciona el título, es otra canción: descartarlo.
    if _significant_title_tokens(title) and match < 0.25 and not (
        artist_norm and artist_norm in strip_accents(channel) and _core_title_match(title, cand_title) > 0.5
    ):
        return -1e9

    score = 40.0 * match
    if "topic" in channel and artist_in_channel:
        score += 130.0
    elif artist_in_channel:
        score += 90.0

    if title_norm in cand_norm:
        score += 65.0
    if artist_in_title:
        score += 30.0
    if "audio" in cand_norm or "official" in cand_norm:
        score += 15.0

    bad_terms = [
        "slowed", "reverb", "remix", "cover", "type beat", "instrumental",
        "karaoke", "nightcore", "8d", "live", "en vivo", "concierto",
        "reaction", "reaccion", "tutorial", "lyrics video fan", "sped up",
        "full album", "album completo", "disco completo", "playlist",
        "pelicula", "película", "movie", "film", "documentary", "documental",
        "podcast", "interview", "entrevista", "mix", "compilation",
        "recopilatorio", "horas", "hours", "1 hour", "2 hours", "3 hours",
        "directo completo", "live at", "session", "sessions",
    ]
    for bad in bad_terms:
        if bad in cand_norm:
            score -= 150.0

    if duration:
        if duration < MIN_TRACK_DURATION_S or duration > MAX_TRACK_DURATION_S:
            return -1e9
        if 60 <= duration <= 420:
            score += 50.0
    else:
        score -= 20.0

    return score


def _yt_search_entries(query: str, limit: int = 8) -> list[dict]:
    """Devuelve las entradas JSON de una búsqueda de yt-dlp (sin descargar)."""
    proc = subprocess.run(
        [
            sys.executable, "-m", "yt_dlp", "--js-runtimes", "node",
            "--flat-playlist", "--no-warnings", "--dump-json",
            f"ytsearch{limit}:{query}",
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        return []
    entries: list[dict] = []
    for line in proc.stdout.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            entries.append(json.loads(line))
        except json.JSONDecodeError:
            continue
    return entries


def search_youtube_url(artist: str, album: str, title: str) -> dict:
    """Busca el audio oficial en YouTube probando varias consultas y validando duración."""
    artist = (artist or "").strip()
    album = (album or "").strip()
    title = (title or "").strip()

    raw_queries = [
        f"{artist} {title} {album}",
        f"{artist} - {title}",
        f"{artist} {title}",
        f"{title} {artist}",
        f"{artist}",
        f"{title}",
    ]
    for variant in _title_variants(title):
        raw_queries.extend(
            [
                f"{artist} {variant} {album}",
                f"{artist} {variant}",
                f"{variant} {artist}",
            ]
        )
    queries: list[str] = []
    for q in raw_queries:
        q = re.sub(r"\s+", " ", q).strip()
        if q and q.lower() not in {x.lower() for x in queries}:
            queries.append(q)

    best_entry: dict | None = None
    best_score = -1e9
    saw_any = False

    for query in queries:
        entries = _yt_search_entries(query)
        if entries:
            saw_any = True
        for entry in entries:
            sc = score_youtube_candidate(entry, artist, title)
            if sc > best_score:
                best_score = sc
                best_entry = entry
        # Canal del artista + título correcto: no hace falta seguir buscando.
        if best_entry and best_score >= 150:
            break

    if not best_entry or best_score < YT_SEARCH_MIN_SCORE:
        rango = f"{format_ts(MIN_TRACK_DURATION_S)}–{format_ts(MAX_TRACK_DURATION_S)}"
        if saw_any:
            raise RuntimeError(
                f"Ningún resultado de YouTube para '{artist} - {title}' parece la canción "
                f"(duración esperada {rango}). Indica una URL explícita si la conoces."
            )
        raise RuntimeError(
            f"No se encontró audio en YouTube para '{artist} - {title}'. "
            "YouTube no devolvió resultados; reintenta o usa una URL explícita."
        )

    url = best_entry.get("webpage_url") or best_entry.get("url")
    if url and not url.startswith("http"):
        url = f"https://www.youtube.com/watch?v={url}"
    best_entry["resolved_url"] = url
    print(
        f"  Candidato elegido (score {best_score:.0f}): "
        f"{best_entry.get('title')} | {best_entry.get('channel') or best_entry.get('uploader')} "
        f"| {best_entry.get('duration')}s"
    )
    return best_entry


def download_audio(url: str, output_mp3: Path, force: bool = False, quality: str | None = None) -> Path:
    """Descarga el audio en MP3 usando yt-dlp."""
    output_mp3.parent.mkdir(parents=True, exist_ok=True)
    if output_mp3.exists() and not force:
        return output_mp3

    audio_quality = quality or (load_settings().get("audio") or {}).get("quality") or "192K"
    template = str(output_mp3.with_suffix(".%(ext)s"))
    base_cmd = [
        sys.executable,
        "-m",
        "yt_dlp",
        "--js-runtimes", "node",
        "-f", "bestaudio/best",
        "-x",
        "--audio-format", "mp3",
        "--audio-quality", audio_quality,
        "--no-playlist",
        "--force-overwrites",
        "-o", template,
    ]
    attempts = [
        base_cmd + [url],
        base_cmd + ["--extractor-args", "youtube:player_client=tv,web_safari", url],
        base_cmd + ["--extractor-args", "youtube:player_client=mweb,web", url],
    ]
    last_stderr = ""
    for cmd in attempts:
        proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
        if proc.returncode == 0 and output_mp3.exists():
            return output_mp3
        last_stderr = proc.stderr
    raise RuntimeError(f"Error al descargar audio con yt-dlp:\n{last_stderr}")


def probe_duration(audio_path: Path) -> float:
    """Obtiene la duración exacta en segundos con ffprobe."""
    proc = subprocess.run(
        [
            "ffprobe",
            "-v", "error",
            "-show_entries", "format=duration",
            "-of", "default=noprint_wrappers=1:nokey=1",
            str(audio_path),
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    return float(proc.stdout.strip())


def prepare_16k_mp3(source_mp3: Path, target_mp3: Path, force: bool = False) -> Path:
    """Convierte a mono 16kHz ligero para enviar a Whisper."""
    target_mp3.parent.mkdir(parents=True, exist_ok=True)
    if target_mp3.exists() and not force:
        return target_mp3
    subprocess.run(
        [
            "ffmpeg", "-y", "-loglevel", "error",
            "-i", str(source_mp3),
            "-ac", "1", "-ar", "16000", "-b:a", "64k",
            str(target_mp3),
        ],
        check=True,
    )
    return target_mp3


def slice_audio_window(source_16k: Path, start: float, end: float, out_mp3: Path) -> Path:
    """Recorta una ventana de audio re-codificando para marcas de tiempo exactas desde 0."""
    out_mp3.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            "ffmpeg", "-y", "-loglevel", "error",
            "-ss", f"{max(0.0, start):.3f}",
            "-to", f"{max(start + 0.5, end):.3f}",
            "-i", str(source_16k),
            "-ac", "1", "-ar", "16000", "-b:a", "64k",
            str(out_mp3),
        ],
        check=True,
    )
    return out_mp3


def _transcribe_http_whisper_chunked(
    audio_path: Path,
    api_url: str,
    api_key: str,
    model: str,
    prompt: str = "",
    language: str | None = None,
    temperature: str = "0",
) -> dict:
    """Trocea audios grandes para no superar el límite de subida del proveedor."""
    duration = probe_duration(audio_path)
    merged: dict = {"text": "", "words": [], "segments": []}
    text_parts: list[str] = []

    with tempfile.TemporaryDirectory(prefix="whisper-chunks-") as tmpdir:
        start = 0.0
        idx = 0
        while start < duration:
            end = min(start + WHISPER_CHUNK_SECONDS, duration)
            chunk_path = Path(tmpdir) / f"chunk-{idx:03d}.mp3"
            slice_audio_window(audio_path, start, end, chunk_path)
            resp = _transcribe_http_whisper(
                chunk_path,
                api_url=api_url,
                api_key=api_key,
                model=model,
                prompt=prompt,
                language=language,
                temperature=temperature,
            )
            if resp.get("text"):
                text_parts.append(resp["text"].strip())
            for w in resp.get("words") or []:
                merged["words"].append({
                    **w,
                    "start": float(w.get("start", 0.0)) + start,
                    "end": float(w.get("end", 0.0)) + start,
                })
            for seg in resp.get("segments") or []:
                merged["segments"].append({
                    **seg,
                    "start": float(seg.get("start", 0.0)) + start,
                    "end": float(seg.get("end", 0.0)) + start,
                })
            if resp.get("language"):
                merged["language"] = resp["language"]
            start = end
            idx += 1

    merged["text"] = " ".join(p for p in text_parts if p)
    return merged


def _transcribe_http_whisper(
    audio_path: Path,
    api_url: str,
    api_key: str,
    model: str,
    prompt: str = "",
    language: str | None = None,
    temperature: str = "0",
) -> dict:
    """Transcribe usando un endpoint compatible con OpenAI Whisper API (Groq / OpenAI / local)."""
    try:
        if audio_path.stat().st_size > MAX_WHISPER_UPLOAD_BYTES:
            print(
                f"  Audio grande ({audio_path.stat().st_size / 1024 / 1024:.1f} MB); "
                "troceando para Whisper..."
            )
            return _transcribe_http_whisper_chunked(
                audio_path,
                api_url=api_url,
                api_key=api_key,
                model=model,
                prompt=prompt,
                language=language,
                temperature=temperature,
            )
    except OSError:
        pass

    headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
    data: list[tuple[str, str]] = [
        ("model", model),
        ("response_format", "verbose_json"),
        ("timestamp_granularities[]", "word"),
        ("timestamp_granularities[]", "segment"),
        ("temperature", temperature),
    ]
    if language:
        data.append(("language", language))
    if prompt:
        data.append(("prompt", prompt[:780]))

    last_err = ""
    for attempt in range(5):
        with audio_path.open("rb") as fh:
            resp = requests.post(
                api_url,
                headers=headers,
                data=data,
                files={"file": (audio_path.name, fh, "audio/mpeg")},
                timeout=180,
            )
        if resp.status_code == 200:
            time.sleep(0.4)
            return resp.json()
        last_err = f"HTTP {resp.status_code}: {resp.text[:300]}"
        if resp.status_code in (429, 500, 502, 503, 504) and attempt < 4:
            retry_after_raw = resp.headers.get("Retry-After")
            try:
                retry_after = float(retry_after_raw) if retry_after_raw else 0.0
            except ValueError:
                retry_after = 0.0
            wait_s = max(retry_after, 4.0 * (attempt + 1))
            print(f"  Whisper API {resp.status_code}, reintentando en {wait_s:.1f}s...")
            time.sleep(wait_s)
            continue
        break
    raise RuntimeError(f"Error en Whisper API ({api_url}): {last_err}")


def _transcribe_local_whisper(
    audio_path: Path,
    model_name: str,
    device: str = "auto",
    compute_type: str = "auto",
    prompt: str = "",
    language: str | None = None,
    temperature: float = 0.0,
) -> dict:
    """Transcribe en local usando faster-whisper o openai-whisper."""
    local_info = detect_local_whisper()
    if not local_info["installed"]:
        raise RuntimeError(
            "No hay motor local de Whisper instalado (ejecuta: uv add faster-whisper)."
        )

    engine = local_info["engine"]
    if engine == "faster-whisper":
        from faster_whisper import WhisperModel

        dev = device if device in ("cpu", "cuda") else "auto"
        ct = compute_type if compute_type in ("int8", "float16", "float32") else "default"
        cache_key = ("faster-whisper", model_name, dev, ct)
        model = _LOCAL_MODEL_CACHE.get(cache_key)
        if model is None:
            model = WhisperModel(model_name, device=dev, compute_type=ct)
            _LOCAL_MODEL_CACHE[cache_key] = model

        segments_iter, info = model.transcribe(
            str(audio_path),
            language=language or None,
            initial_prompt=prompt or None,
            word_timestamps=True,
            temperature=temperature,
        )
        words: list[dict] = []
        segments: list[dict] = []
        for seg in segments_iter:
            segments.append({
                "start": float(seg.start),
                "end": float(seg.end),
                "text": (seg.text or "").strip(),
            })
            for w in getattr(seg, "words", None) or []:
                txt = (w.word or "").strip()
                if txt:
                    words.append({
                        "word": txt,
                        "start": float(w.start),
                        "end": float(w.end),
                    })
        return {
            "words": words,
            "segments": segments,
            "language": getattr(info, "language", None),
        }

    import whisper

    dev = "cpu" if device == "cpu" else None
    cache_key = ("openai-whisper", model_name, dev or "auto", "default")
    model = _LOCAL_MODEL_CACHE.get(cache_key)
    if model is None:
        model = whisper.load_model(model_name, device=dev)
        _LOCAL_MODEL_CACHE[cache_key] = model

    res = model.transcribe(
        str(audio_path),
        language=language or None,
        initial_prompt=prompt or None,
        word_timestamps=True,
        temperature=temperature,
    )
    words = []
    segments = []
    for seg in res.get("segments") or []:
        segments.append({
            "start": float(seg.get("start", 0.0)),
            "end": float(seg.get("end", 0.0)),
            "text": (seg.get("text") or "").strip(),
        })
        for w in seg.get("words") or []:
            txt = (w.get("word") or "").strip()
            if txt:
                words.append({
                    "word": txt,
                    "start": float(w.get("start", 0.0)),
                    "end": float(w.get("end", 0.0)),
                })
    return {
        "words": words,
        "segments": segments,
        "language": res.get("language"),
    }


def transcribe_audio(
    audio_path: Path,
    prompt: str = "",
    language: str | None = "es",
    temperature: str = "0",
    settings: dict | None = None,
) -> dict:
    """Transcribe un audio usando el proveedor configurado (groq, openai o local)."""
    s = settings or load_settings()
    w = s.get("whisper") or {}
    provider = w.get("provider") or "groq"

    if provider == "groq":
        key, _ = get_effective_groq_key(s)
        if not key:
            raise RuntimeError("Falta GROQ_API_KEY en Ajustes o en .env.")
        return _transcribe_http_whisper(
            audio_path=audio_path,
            api_url=GROQ_API_URL,
            api_key=key,
            model=w.get("groqModel") or GROQ_MODEL,
            prompt=prompt,
            language=language,
            temperature=temperature,
        )

    if provider == "openai":
        base_url = (w.get("openaiBaseUrl") or "https://api.openai.com/v1").rstrip("/")
        key, _ = get_effective_openai_key(s)
        return _transcribe_http_whisper(
            audio_path=audio_path,
            api_url=f"{base_url}/audio/transcriptions",
            api_key=key,
            model=w.get("openaiModel") or "whisper-1",
            prompt=prompt,
            language=language,
            temperature=temperature,
        )

    if provider == "local":
        try:
            temp_val = float(temperature)
        except ValueError:
            temp_val = 0.0
        return _transcribe_local_whisper(
            audio_path=audio_path,
            model_name=w.get("localModel") or "small",
            device=w.get("localDevice") or "auto",
            compute_type=w.get("localComputeType") or "auto",
            prompt=prompt,
            language=language,
            temperature=temp_val,
        )

    raise RuntimeError(f"Proveedor Whisper desconocido: {provider}")


def _multilingual_windows(
    duration: float,
    window_seconds: float = MULTILINGUAL_WINDOW_SECONDS,
    overlap_seconds: float = MULTILINGUAL_OVERLAP_SECONDS,
) -> list[tuple[float, float]]:
    """Divide la pista en ventanas solapadas que no crucen de golpe un cambio de idioma."""
    if duration <= 0:
        return []
    if duration <= window_seconds:
        return [(0.0, duration)]
    step = max(1.0, window_seconds - overlap_seconds)
    windows: list[tuple[float, float]] = []
    start = 0.0
    while start < duration:
        end = min(duration, start + window_seconds)
        windows.append((start, end))
        if end >= duration:
            break
        start += step
    return windows


def _merge_overlapping_words(
    merged: list[dict],
    new_words: list[dict],
    overlap_start: float,
    overlap_end: float,
    replace_overlap: bool = False,
    tolerance: float = 0.75,
) -> list[dict]:
    """Fusiona palabras de dos ventanas solapadas sin duplicar el tramo común."""
    if not merged:
        return list(new_words)
    if not new_words:
        return merged

    if replace_overlap:
        cut = overlap_start - 0.01
        merged = [w for w in merged if w["start"] < cut]
        merged.extend(w for w in new_words if w["start"] >= cut)
        return merged

    left_region = [
        w for w in merged
        if w["end"] >= overlap_start - tolerance and w["start"] <= overlap_end + tolerance
    ]
    right_region = [w for w in new_words if w["start"] <= overlap_end + tolerance]
    if not left_region or not right_region:
        merged.extend(new_words)
        return merged

    left_keys = [_word_token_key(w["word"]) for w in left_region]
    right_keys = [_word_token_key(w["word"]) for w in right_region]
    max_k = min(15, len(left_keys), len(right_keys))
    for k in range(max_k, 0, -1):
        suffix = left_keys[-k:]
        limit = min(len(right_keys) - k, 6)
        for rs in range(0, limit + 1):
            if right_keys[rs:rs + k] == suffix:
                merged.extend(right_region[rs + k:])
                merged.extend(new_words[len(right_region):])
                return merged

    cutoff = float(merged[-1]["end"])
    merged.extend(w for w in right_region if w["start"] >= cutoff - 0.15)
    merged.extend(new_words[len(right_region):])
    return merged


def transcribe_audio_multilingual(
    audio_path: Path,
    prompt: str = "",
    temperature: str = "0",
    settings: dict | None = None,
    window_seconds: float = MULTILINGUAL_WINDOW_SECONDS,
    overlap_seconds: float = MULTILINGUAL_OVERLAP_SECONDS,
) -> dict:
    """Transcribe por ventanas conservando el idioma original de cada tramo.

    Whisper detecta un único idioma para todo el audio, así que un intro en
    inglés dentro de una canción en español acaba traducido. Aquí cada ventana
    detecta su idioma y solo se acepta un cambio si es a un idioma seguro
    (SECONDARY_SAFE_LANGUAGES). Si la detección es dudosa se re-transcribe con
    el idioma dominante para no colar idiomas espurios.
    """
    duration = probe_duration(audio_path)
    windows = _multilingual_windows(duration, window_seconds, overlap_seconds)
    if len(windows) <= 1:
        return transcribe_audio(
            audio_path,
            prompt=prompt,
            language=None,
            temperature=temperature,
            settings=settings,
        )

    results: list[dict] = []
    chunk_paths: list[Path] = []
    with tempfile.TemporaryDirectory(prefix="whisper-multiling-") as tmpdir:
        for idx, (start, end) in enumerate(windows):
            chunk = Path(tmpdir) / f"win-{idx:03d}.mp3"
            slice_audio_window(audio_path, start, end, chunk)
            chunk_paths.append(chunk)
            resp = transcribe_audio(
                chunk,
                prompt=prompt,
                language=None,
                temperature=temperature,
                settings=settings,
            )
            results.append({
                "start": start,
                "end": end,
                "resp": resp,
                "lang": language_code(resp.get("language")),
            })

        weights: dict[str, float] = {}
        for item in results:
            lang = item["lang"]
            if lang:
                weights[lang] = weights.get(lang, 0.0) + (item["end"] - item["start"])
        dominant = max(weights, key=weights.get) if weights else None

        if dominant:
            accepted_languages = SECONDARY_SAFE_LANGUAGES | {dominant}
            if dominant == "en":
                accepted_languages.add("es")
            for item, chunk in zip(results, chunk_paths):
                lang = item["lang"]
                short = (item["end"] - item["start"]) < 4.0
                accepted = lang is None or lang in accepted_languages
                if short and lang != dominant:
                    accepted = False
                if accepted:
                    continue
                item["resp"] = transcribe_audio(
                    chunk,
                    prompt=prompt,
                    language=dominant,
                    temperature=temperature,
                    settings=settings,
                )
                item["lang"] = dominant

        merged_words: list[dict] = []
        prev_end = 0.0
        prev_lang: str | None = None
        for item in results:
            words = [
                w for w in extract_words(item["resp"], offset=item["start"])
                if any(ch.isalnum() for ch in w["word"])
            ]
            replace_overlap = bool(prev_lang and item["lang"] and item["lang"] != prev_lang)
            merged_words = _merge_overlapping_words(
                merged_words,
                words,
                overlap_start=item["start"],
                overlap_end=prev_end,
                replace_overlap=replace_overlap,
            )
            prev_end = item["end"]
            prev_lang = item["lang"]

    merged_words.sort(key=lambda w: (w["start"], w["end"]))
    merged_words = filter_whisper_bursts(merged_words)
    merged_segments = _split_words_into_lines(merged_words)
    text = " ".join(s["text"] for s in merged_segments).strip()

    return {
        "text": text,
        "language": dominant,
        "words": merged_words,
        "segments": merged_segments,
    }


def test_whisper_backend(override: dict | None = None) -> dict:
    """Comprueba la conectividad o disponibilidad del motor Whisper sin transcribir audio."""
    base = load_settings()
    if override:
        merged = _sanitize_settings(_deep_merge(base, override))
        if isinstance((override.get("whisper") or {}), dict):
            w_ov = override["whisper"]
            if not str(w_ov.get("groqApiKey") or "").strip():
                merged["whisper"]["groqApiKey"] = base["whisper"]["groqApiKey"]
            if not str(w_ov.get("openaiApiKey") or "").strip():
                merged["whisper"]["openaiApiKey"] = base["whisper"]["openaiApiKey"]
    else:
        merged = base

    w = merged["whisper"]
    provider = w["provider"]

    if provider == "groq":
        key, _ = get_effective_groq_key(merged)
        if not key:
            return {"ok": False, "message": "Falta la clave API de Groq (GROQ_API_KEY)."}
        try:
            resp = requests.get(
                "https://api.groq.com/openai/v1/models",
                headers={"Authorization": f"Bearer {key}"},
                timeout=10,
            )
            if resp.status_code == 200:
                return {"ok": True, "message": f"Conexión correcta con Groq ({w['groqModel']})."}
            return {"ok": False, "message": f"Groq respondió HTTP {resp.status_code}."}
        except requests.RequestException as exc:
            return {"ok": False, "message": f"Error de red al conectar con Groq: {exc}"}

    if provider == "openai":
        base_url = (w.get("openaiBaseUrl") or "").rstrip("/")
        if not base_url:
            return {"ok": False, "message": "Indica una URL base válida."}
        key, _ = get_effective_openai_key(merged)
        headers = {"Authorization": f"Bearer {key}"} if key else {}
        try:
            resp = requests.get(f"{base_url}/models", headers=headers, timeout=10)
            if resp.status_code == 200:
                return {"ok": True, "message": f"Endpoint accesible ({w['openaiModel']})."}
            return {"ok": False, "message": f"El endpoint respondió HTTP {resp.status_code}."}
        except requests.RequestException as exc:
            return {"ok": False, "message": f"No se pudo conectar a {base_url}: {exc}"}

    if provider == "local":
        info = detect_local_whisper()
        if not info["installed"]:
            return {
                "ok": False,
                "message": "No instalado. Ejecuta `uv add faster-whisper` para usar Whisper en local.",
            }
        return {
            "ok": True,
            "message": f"Motor local listo: {info['engine']} (modelo {w['localModel']}, dispositivo {w['localDevice']}).",
        }

    return {"ok": False, "message": f"Proveedor no soportado: {provider}"}


def filter_whisper_bursts(words: list[dict]) -> list[dict]:
    """Filtra ráfagas colapsadas de Whisper (~0.02s/palabra) y ecos fuera de orden."""
    if not words:
        return []

    n = len(words)
    drop = [False] * n

    i = 0
    while i < n:
        j = i
        while j < n and (words[j]["end"] - words[j]["start"]) <= 0.045:
            j += 1
        if j - i >= 3:
            for k in range(i, j):
                drop[k] = True
        i = max(j, i + 1)

    for idx in range(n - 4):
        if (words[idx + 4]["end"] - words[idx]["start"]) <= 0.30:
            for k in range(idx, idx + 5):
                drop[k] = True

    filtered: list[dict] = []
    max_start = -1.0
    for idx, w in enumerate(words):
        if drop[idx]:
            continue
        dur = w["end"] - w["start"]
        if max_start >= 0.0:
            if w["start"] < max_start - 0.80:
                continue
            if w["start"] < max_start - 0.30 and dur <= 0.12:
                continue
        w_clean = dict(w)
        if dur > 3.5:
            w_clean["start"] = round(max(w_clean["start"], w_clean["end"] - 1.5), 3)
        max_start = max(max_start, w_clean["start"])
        filtered.append(w_clean)

    return filtered


def extract_words(whisper_json: dict, offset: float = 0.0) -> list[dict]:
    """Extrae la lista ordenada de palabras filtrando ráfagas colapsadas."""
    raw_words = whisper_json.get("words") or []
    words: list[dict] = []
    if raw_words:
        for w in raw_words:
            txt = (w.get("word") or "").strip()
            if not txt:
                continue
            start = float(w.get("start", 0.0)) + offset
            end = float(w.get("end", start)) + offset
            words.append({"word": txt, "start": start, "end": max(start, end)})
        return filter_whisper_bursts(words)

    for seg in whisper_json.get("segments") or []:
        seg_text = (seg.get("text") or "").strip()
        parts = seg_text.split()
        if not parts:
            continue
        s_start = float(seg.get("start", 0.0)) + offset
        s_end = max(s_start + 0.1, float(seg.get("end", s_start)) + offset)
        step = (s_end - s_start) / len(parts)
        for idx, tok in enumerate(parts):
            w_start = s_start + idx * step
            words.append({"word": tok, "start": w_start, "end": w_start + step})
    return filter_whisper_bursts(words)


def _word_token_key(token: str) -> str:
    key = re.sub(r"[^0-9a-záéíóúñü]+", "", strip_accents((token or "").lower()))
    return key or (token or "").strip().lower()


def _proportional_word_timings(tokens: list[str], start: float, end: float) -> list[dict]:
    """Reparte el tiempo del verso entre sus palabras cuando no hay datos de Whisper."""
    if not tokens:
        return []
    span = max(0.1, float(end) - float(start))
    weights = [max(1, len(_word_token_key(t))) for t in tokens]
    total = sum(weights) or len(tokens)
    timings: list[dict] = []
    cursor = float(start)
    for token, weight in zip(tokens, weights):
        duration = span * (weight / total)
        word_end = min(float(end), cursor + duration)
        if word_end <= cursor:
            word_end = cursor + 0.05
        timings.append({"text": token, "start": round(cursor, 3), "end": round(word_end, 3)})
        cursor = word_end
    return timings


def build_line_word_timings(
    line_text: str,
    start: float,
    end: float,
    whisper_words: list[dict] | None = None,
) -> list[dict]:
    """Timings por palabra del texto mostrado, alineados con Whisper cuando es posible."""
    tokens = (line_text or "").split()
    if not tokens:
        return []
    if not isinstance(start, (int, float)) or not isinstance(end, (int, float)) or end <= start:
        return []
    if not whisper_words:
        return _proportional_word_timings(tokens, start, end)

    window = [
        w
        for w in whisper_words
        if float(w.get("end", 0.0)) >= start - 0.25
        and float(w.get("start", 0.0)) <= end + 0.25
    ]
    if not window:
        return _proportional_word_timings(tokens, start, end)

    left = [_word_token_key(t) for t in tokens]
    right = [_word_token_key(str(w.get("word", ""))) for w in window]
    matcher = difflib.SequenceMatcher(None, left, right, autojunk=False)
    mapped: list[dict | None] = [None] * len(tokens)
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag != "equal":
            continue
        for offset in range(i2 - i1):
            mapped[i1 + offset] = window[j1 + offset]

    if all(word is None for word in mapped):
        return _proportional_word_timings(tokens, start, end)

    bounds: list[tuple[float, float] | None] = [None] * len(tokens)
    for idx, word in enumerate(mapped):
        if word is None:
            continue
        w_start = max(float(start), min(float(word.get("start", start)), float(end)))
        w_end = max(w_start + 0.05, min(float(word.get("end", w_start)), float(end)))
        bounds[idx] = (w_start, w_end)

    n = len(tokens)
    first = next(i for i, bound in enumerate(bounds) if bound is not None)
    if first > 0:
        head = _proportional_word_timings(tokens[:first], start, bounds[first][0])
        for offset, item in enumerate(head):
            bounds[offset] = (item["start"], item["end"])

    last = max(i for i, bound in enumerate(bounds) if bound is not None)
    if last < n - 1:
        tail = _proportional_word_timings(tokens[last + 1 :], bounds[last][1], end)
        for offset, item in enumerate(tail):
            bounds[last + 1 + offset] = (item["start"], item["end"])

    idx = 0
    while idx < n:
        if bounds[idx] is not None:
            idx += 1
            continue
        j = idx
        while j < n and bounds[j] is None:
            j += 1
        gap_start = bounds[idx - 1][1] if idx > 0 and bounds[idx - 1] else start
        gap_end = bounds[j][0] if j < n and bounds[j] else end
        if gap_end <= gap_start:
            gap_end = min(float(end), gap_start + 0.05 * (j - idx))
        chunk = _proportional_word_timings(
            tokens[idx:j], gap_start, max(gap_start + 0.05, gap_end)
        )
        for offset, item in enumerate(chunk):
            bounds[idx + offset] = (item["start"], item["end"])
        idx = j

    timings: list[dict] = []
    cursor = float(start)
    for token, bound in zip(tokens, bounds):
        word_start, word_end = bound if bound else (cursor, cursor + 0.05)
        word_start = max(cursor, float(word_start))
        word_end = max(word_start + 0.05, float(word_end))
        if word_end > end:
            word_end = max(word_start, float(end))
        timings.append(
            {"text": token, "start": round(word_start, 3), "end": round(word_end, 3)}
        )
        cursor = word_end
    return timings


def attach_word_timings(lines: list[dict], whisper_words: list[dict] | None = None) -> list[dict]:
    """Añade timings por palabra a cada verso (Whisper si hay, si no reparto proporcional)."""
    for line in lines or []:
        start = line.get("start")
        end = line.get("end")
        if not isinstance(start, (int, float)) or not isinstance(end, (int, float)):
            continue
        line["words"] = build_line_word_timings(
            line.get("text", ""), float(start), float(end), whisper_words
        )
    return lines


def align_lines_to_words(
    lines: list[dict],
    words: list[dict],
    line_indices: list[int] | None = None,
) -> dict[int, dict]:
    """Alinea versos ordenados con palabras de Whisper mediante programación dinámica monótona."""
    if line_indices is None:
        line_indices = list(range(len(lines)))

    lyric_tokens: list[tuple[int, int, bool, str]] = []
    line_token_counts: dict[int, tuple[int, int]] = {}
    for l_idx in line_indices:
        toks = tokenize_lyric_line(lines[l_idx]["text"])
        main_count = sum(1 for _, is_adlib in toks if not is_adlib)
        line_token_counts[l_idx] = (len(toks), main_count)
        for pos, (tok, is_adlib) in enumerate(toks):
            lyric_tokens.append((l_idx, pos, is_adlib, tok))

    n = len(lyric_tokens)
    m = len(words)
    if n == 0 or m == 0:
        return {
            l_idx: {"start": None, "end": None, "confidence": 0.0, "opening_matched": False, "matched_text": ""}
            for l_idx in line_indices
        }

    dp = [[0.0] * (m + 1) for _ in range(n + 1)]
    back = [[0] * (m + 1) for _ in range(n + 1)]

    for i in range(1, n + 1):
        skip_cost = -0.10 if lyric_tokens[i - 1][2] else -0.34
        dp[i][0] = dp[i - 1][0] + skip_cost
        back[i][0] = 2

    for i in range(1, n + 1):
        l_idx, _, is_adlib, l_tok = lyric_tokens[i - 1]
        skip_l_cost = -0.10 if is_adlib else -0.34
        row_prev = dp[i - 1]
        row_curr = dp[i]
        row_back = back[i]
        for j in range(1, m + 1):
            w_tok = words[j - 1]["word"]
            sim = token_similarity(l_tok, w_tok)
            if sim >= 0.60:
                match_score = row_prev[j - 1] + (2.3 * sim - 0.55)
            else:
                match_score = row_prev[j - 1] - 1.6

            del_l_score = row_prev[j] + skip_l_cost
            skip_w_score = row_curr[j - 1] - 0.14

            if match_score >= del_l_score and match_score >= skip_w_score:
                row_curr[j] = match_score
                row_back[j] = 1
            elif del_l_score >= skip_w_score:
                row_curr[j] = del_l_score
                row_back[j] = 2
            else:
                row_curr[j] = skip_w_score
                row_back[j] = 3

    best_j = max(range(m + 1), key=lambda j: dp[n][j])
    i, j = n, best_j
    matches_by_line: dict[int, list[tuple[int, bool, int, float]]] = {l_idx: [] for l_idx in line_indices}

    while i > 0 and j > 0:
        move = back[i][j]
        if move == 1:
            l_idx, pos, is_adlib, l_tok = lyric_tokens[i - 1]
            sim = token_similarity(l_tok, words[j - 1]["word"])
            if sim >= 0.60:
                matches_by_line[l_idx].append((pos, is_adlib, j - 1, sim))
            i -= 1
            j -= 1
        elif move == 2:
            i -= 1
        else:
            j -= 1

    results: dict[int, dict] = {}
    for l_idx in line_indices:
        matches = sorted(matches_by_line[l_idx], key=lambda x: x[0])
        total_toks, main_toks = line_token_counts[l_idx]
        if not matches:
            results[l_idx] = {
                "start": None,
                "end": None,
                "confidence": 0.0,
                "opening_matched": False,
                "matched_text": "",
            }
            continue

        main_matches = [mt for mt in matches if not mt[1]]
        anchor_matches = main_matches if main_matches else matches

        matched_chars = sum(len(words[mt[2]]["word"]) for mt in anchor_matches)
        if main_toks >= 4 and (len(anchor_matches) <= 1 or matched_chars <= 6):
            results[l_idx] = {
                "start": None,
                "end": None,
                "confidence": 0.0,
                "opening_matched": False,
                "matched_text": "",
            }
            continue

        first_pos, _, first_w_idx, _ = anchor_matches[0]
        _, _, last_w_idx, _ = matches[-1]

        first_w_start = words[first_w_idx]["start"]
        last_w_end = words[last_w_idx]["end"]

        if len(anchor_matches) >= 3 and (last_w_end - first_w_start) < 0.07 * len(anchor_matches):
            results[l_idx] = {
                "start": None,
                "end": None,
                "confidence": 0.0,
                "opening_matched": False,
                "matched_text": "",
            }
            continue

        if main_matches:
            toks_list = tokenize_lyric_line(lines[l_idx]["text"])
            missed_opening = sum(1 for p, (_, adl) in enumerate(toks_list[:first_pos]) if not adl)
        else:
            missed_opening = first_pos

        opening_matched = missed_opening == 0
        back_shift = min(1.5, missed_opening * 0.24)
        est_start = max(0.0, first_w_start - back_shift)

        if main_toks > 0:
            ratio = len(main_matches) / main_toks
        else:
            ratio = len(matches) / max(1, total_toks)
        avg_sim = sum(mt[3] for mt in anchor_matches) / len(anchor_matches)
        conf = min(1.0, 0.65 * ratio * avg_sim + (0.35 if opening_matched else 0.10))

        snippet = " ".join(words[mt[2]]["word"] for mt in matches[:6])
        results[l_idx] = {
            "start": round(est_start, 3),
            "end": round(max(est_start + 0.2, last_w_end), 3),
            "confidence": round(conf, 3),
            "opening_matched": opening_matched,
            "matched_text": snippet,
        }

    return results


def is_mostly_english(lines: list[dict], indices: list[int]) -> bool:
    """Detecta si un bloque de versos está mayormente en inglés."""
    tokens = []
    for idx in indices:
        for tok, _ in tokenize_lyric_line(lines[idx]["text"]):
            tokens.append(strip_accents(tok.lower()))
    if not tokens:
        return False
    hits = sum(1 for t in tokens if t in ENGLISH_MARKERS)
    return hits >= max(2, len(tokens) // 3)


def detect_whisper_language(lines: list[dict], indices: list[int]) -> str | None:
    """Detecta el idioma dominante para sugerirlo a Whisper ('es', 'en' o None para auto)."""
    if not indices:
        return None

    raw_text = " ".join(lines[idx]["text"] for idx in indices)
    tokens = [
        strip_accents(tok.lower())
        for idx in indices
        for tok, _ in tokenize_lyric_line(lines[idx]["text"])
    ]
    if not tokens:
        return None

    es_chars = sum(1 for ch in raw_text.lower() if ch in "áéíóúñ¿¡")
    es_hits = sum(1 for t in tokens if t in SPANISH_MARKERS)
    en_hits = sum(1 for t in tokens if t in ENGLISH_MARKERS)

    if es_chars >= 2 or es_hits > en_hits and es_hits >= max(2, len(tokens) // 6):
        return "es"
    if en_hits > es_hits and en_hits >= max(2, len(tokens) // 4):
        return "en"
    return None


def refine_low_confidence_windows(
    lines: list[dict],
    alignments: dict[int, dict],
    source_16k: Path,
    duration: float,
    sync_cache_dir: Path,
    slug: str,
    track_num: int,
    force_transcribe: bool = False,
    forced_language: str | None = None,
    settings: dict | None = None,
) -> tuple[dict[int, dict], dict[int, int]]:
    """Pasada 2: re-transcribe ventanas focalizadas (<=18s) para versos con baja confianza o desfase."""
    n = len(lines)
    pass_used = {i: 1 for i in range(n)}

    for round_idx in range(2):
        flagged = set()
        bunched_set = set()
        for i in range(n):
            al = alignments[i]
            prev_start = alignments[i - 1]["start"] if i > 0 else 0.0
            gap_large = (
                al["start"] is not None
                and prev_start is not None
                and (al["start"] - prev_start) > 10.0
            )
            bunched = (
                i < n - 1
                and al["start"] is not None
                and alignments[i + 1]["start"] is not None
                and len(tokenize_lyric_line(lines[i]["text"])) >= 4
                and (alignments[i + 1]["start"] - al["start"]) < 1.0
            )
            stale_order = (
                i > 0
                and al["start"] is not None
                and alignments[i - 1]["start"] is not None
                and al["start"] < alignments[i - 1]["start"] + (0.6 if len(tokenize_lyric_line(lines[i - 1]["text"])) >= 4 else 0.25)
            )
            if bunched or stale_order:
                bunched_set.add(i)
            if round_idx == 0:
                if al["start"] is None or al["confidence"] < 0.60 or not al["opening_matched"] or gap_large or bunched or stale_order:
                    flagged.add(i)
            elif bunched or stale_order:
                flagged.add(i)

        if not flagged:
            break

        sorted_flagged = sorted(flagged)
        windows: list[list[int]] = []
        for idx in sorted_flagged:
            if not windows or idx - windows[-1][-1] > 2:
                windows.append([idx])
            else:
                windows[-1].append(idx)

        changed_any = False
        for w_num, group in enumerate(windows, start=1):
            g_start = group[0]
            g_end = group[-1]

            win_start = 0.0
            for left in range(g_start - 1, -1, -1):
                if (
                    left not in bunched_set
                    and alignments[left]["end"] is not None
                    and alignments[left]["confidence"] >= 0.60
                ):
                    win_start = max(0.0, alignments[left]["end"] - 1.8)
                    break

            win_end = duration
            for right in range(g_end + 1, n):
                if (
                    right not in bunched_set
                    and alignments[right]["start"] is not None
                    and alignments[right]["confidence"] >= 0.60
                    and alignments[right]["start"] > win_start + 1.5
                ):
                    win_end = min(duration, alignments[right]["start"] + 2.2)
                    break

            if win_end - win_start < 1.5 or (win_end - win_start) > duration * 0.85:
                continue

            ctx_indices = list(range(max(0, g_start - 1), min(n, g_end + 3)))
            target_indices = list(range(g_start, g_end + 1))
            lang = forced_language or detect_whisper_language(lines, target_indices)

            sub_windows: list[tuple[float, float]] = []
            if (win_end - win_start) <= 20.0:
                sub_windows.append((win_start, win_end))
            else:
                cur = win_start
                while cur < win_end:
                    sub_end = min(win_end, cur + 18.0)
                    sub_windows.append((cur, sub_end))
                    if sub_end >= win_end:
                        break
                    cur += 14.0

            merged_words: list[dict] = []
            prev_sub_end: float | None = None
            round_tag = "" if round_idx == 0 else f"r{round_idx + 1}-"
            for sub_idx, (sub_s, sub_e) in enumerate(sub_windows, start=1):
                suffix = "" if len(sub_windows) == 1 else f"s{sub_idx}"
                win_mp3 = sync_cache_dir / f"{track_num:02d}-{slug}-{round_tag}win{w_num}{suffix}.mp3"
                win_json_path = sync_cache_dir / f"{track_num:02d}-{slug}-{round_tag}win{w_num}{suffix}.json"

                if win_json_path.exists() and not force_transcribe:
                    win_resp = json.loads(win_json_path.read_text(encoding="utf-8"))
                else:
                    slice_audio_window(source_16k, sub_s, sub_e, win_mp3)
                    win_resp = transcribe_audio(win_mp3, prompt="", language=lang, temperature="0", settings=settings)
                    if (sub_e - sub_s) >= 3.0 and len(extract_words(win_resp)) < 4:
                        win_resp_t = transcribe_audio(win_mp3, prompt="", language=lang, temperature="0.2", settings=settings)
                        if len(extract_words(win_resp_t)) > len(extract_words(win_resp)):
                            win_resp = win_resp_t
                    win_json_path.write_text(json.dumps(win_resp, ensure_ascii=False, indent=2), encoding="utf-8")

                sub_words = extract_words(win_resp, offset=sub_s)
                if prev_sub_end is None:
                    merged_words.extend(sub_words)
                else:
                    cut = (prev_sub_end + sub_s) / 2.0
                    merged_words = [w for w in merged_words if w["start"] < cut]
                    merged_words.extend(w for w in sub_words if w["start"] >= cut)
                prev_sub_end = sub_e

            merged_words = filter_whisper_bursts(merged_words)
            win_align = align_lines_to_words(lines, merged_words, line_indices=ctx_indices)

            for idx in ctx_indices:
                cand = win_align.get(idx)
                curr = alignments[idx]
                if not cand or cand["start"] is None:
                    continue
                is_target = idx in target_indices
                prev_ok_start = alignments[idx - 1]["start"] if idx > 0 else None
                stale_here = (
                    prev_ok_start is not None
                    and curr["start"] is not None
                    and curr["start"] < prev_ok_start + 0.45
                    and cand["start"] >= prev_ok_start + 0.40
                )
                if not is_target and not stale_here:
                    continue
                was_bunched = idx in bunched_set
                improved = (
                    curr["start"] is None
                    or stale_here
                    or (was_bunched and cand["confidence"] >= 0.55)
                    or cand["confidence"] > curr["confidence"] + 0.05
                    or (not curr["opening_matched"] and cand["opening_matched"] and cand["confidence"] >= curr["confidence"] - 0.05)
                )
                if improved:
                    alignments[idx] = cand
                    pass_used[idx] = 2
                    changed_any = True

        if not changed_any:
            break

    return alignments, pass_used


def finalize_timestamps(
    lines: list[dict],
    alignments: dict[int, dict],
    pass_used: dict[int, int],
    duration: float,
) -> list[dict]:
    """Interpola huecos sin ancla y garantiza marcas de tiempo estrictamente monótonas."""
    n = len(lines)
    if n == 0:
        return []

    anchored = [i for i in range(n) if alignments[i]["start"] is not None]

    i = 0
    while i < n:
        if alignments[i]["start"] is not None:
            i += 1
            continue

        run_start = i
        while i < n and alignments[i]["start"] is None:
            i += 1
        run_end = i - 1

        prev_anchor = max((a for a in anchored if a < run_start), default=None)
        next_anchor = min((a for a in anchored if a > run_end), default=None)
        run_len = run_end - run_start + 1

        if prev_anchor is None and next_anchor is not None:
            t1 = alignments[next_anchor]["start"]
            t0 = max(0.3, t1 - run_len * min(3.2, t1 / max(1, run_len + 0.5)))
        elif prev_anchor is not None and next_anchor is not None:
            t0 = alignments[prev_anchor]["end"] or alignments[prev_anchor]["start"]
            t1 = alignments[next_anchor]["start"]
            if t1 <= t0 + 0.3:
                t1 = t0 + run_len * 0.6
        elif prev_anchor is not None:
            raw_end = alignments[prev_anchor]["end"] or alignments[prev_anchor]["start"]
            raw_start = alignments[prev_anchor]["start"]
            if raw_end >= duration - 0.8 and (duration - raw_start) > 2.5 * (run_len + 1):
                t0 = min(raw_end, raw_start + 3.2)
            else:
                t0 = min(raw_end, max(0.0, duration - 0.8 * run_len))
            t1 = min(duration - 0.4, max(t0 + run_len * 0.8, t0 + run_len * 2.8))
        else:
            t0 = 0.0
            t1 = duration

        weights = [max(2, len(tokenize_lyric_line(lines[k]["text"]))) for k in range(run_start, run_end + 1)]
        total_w = sum(weights)
        span = max(0.4 * run_len, t1 - t0)
        cursor = t0
        for idx_in_run, k in enumerate(range(run_start, run_end + 1)):
            dur_k = span * (weights[idx_in_run] / total_w)
            alignments[k]["start"] = round(max(0.0, cursor), 3)
            alignments[k]["end"] = round(min(duration, cursor + max(0.3, dur_k * 0.9)), 3)
            alignments[k]["matched_text"] = "(interpolado)"
            cursor += dur_k

    prev_start = -0.2
    prev_end = 0.0
    out: list[dict] = []
    for i, orig in enumerate(lines):
        al = alignments[i]
        start = max(0.0, float(al["start"]))
        if (
            not al.get("opening_matched")
            and al.get("matched_text") != "(interpolado)"
            and i > 0
            and alignments[i - 1]["confidence"] >= 0.60
        ):
            start = max(start, prev_end - 0.05)
        if start < prev_start + 0.15:
            start = prev_start + 0.15
        start = min(start, max(0.0, duration - 0.25))

        end = max(start + 0.2, float(al["end"] or (start + 1.5)))
        end = min(end, duration)
        prev_start = start
        prev_end = end

        out.append(
            {
                "text": orig["text"],
                "section": orig.get("section"),
                "sectionStart": bool(orig.get("sectionStart")),
                "start": round(start, 3),
                "end": round(end, 3),
                "confidence": al["confidence"],
                "_pass": pass_used[i],
                "_match": al["matched_text"],
            }
        )

    for i in range(len(out) - 2, -1, -1):
        if out[i]["start"] >= out[i + 1]["start"]:
            out[i]["start"] = round(max(0.0, out[i + 1]["start"] - 0.2), 3)
            out[i]["end"] = round(max(out[i]["start"] + 0.15, min(out[i]["end"], out[i + 1]["start"])), 3)
    return out


def _atomic_write_json(path: Path, data: dict) -> None:
    tmp_path = path.with_suffix(".json.tmp")
    tmp_path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp_path, path)


def _is_track_synced(track: dict) -> bool:
    return bool(
        track.get("audio")
        and any(isinstance(line.get("start"), (int, float)) for line in track.get("lines", []))
    )



def _clear_track_sync_cache(item_dir: Path, track_number: int) -> None:
    sync_dir = item_dir / "sync_cache"
    if sync_dir.is_dir():
        for path in sync_dir.glob(f"{track_number:02d}-*"):
            path.unlink(missing_ok=True)


def _invalidate_track_audio(item_dir: Path, track_number: int, audio_path: Path | None) -> None:
    """Borra el audio y la caché de sincronización de una pista (p. ej. un vídeo equivocado)."""
    if audio_path is not None:
        audio_path.unlink(missing_ok=True)
    _clear_track_sync_cache(item_dir, track_number)


def sync_item_track(
    item_id: str,
    track_number: int,
    explicit_url: str | None = None,
    force_download: bool = False,
    force_transcribe: bool = False,
    progress_cb: ProgressCallback | None = None,
    step_idx: int = 1,
    step_total: int = 1,
) -> dict:
    """Descarga audio y sincroniza versos de una pista concreta de un ítem."""
    item_dir = ITEMS_DIR / item_id
    meta_path = item_dir / "meta.json"
    if not meta_path.exists():
        raise FileNotFoundError(f"No existe el ítem '{item_id}' en la biblioteca.")

    item_data = json.loads(meta_path.read_text(encoding="utf-8"))
    tracks = item_data.get("tracks", [])
    track = next((t for t in tracks if t.get("number") == track_number), None)
    if not track:
        raise ValueError(f"No existe la pista {track_number} en '{item_id}'.")

    artist = item_data.get("artist", "")
    album_title = item_data.get("title", "") if item_data.get("type") == "album" else ""
    title = track["title"]
    slug = sanitize_name(title) or f"track-{track_number}"

    settings = load_settings()
    ready, provider_label, reason = is_transcription_configured(settings)
    if not ready:
        raise RuntimeError(reason)

    pref_lang = (settings.get("whisper") or {}).get("language") or "auto"
    forced_language = None if pref_lang == "auto" else pref_lang
    audio_quality = (settings.get("audio") or {}).get("quality") or "192K"

    audio_dir = item_dir / "audio"
    sync_cache_dir = item_dir / "sync_cache"
    existing_audio = track.get("audio")
    existing_path = (item_dir / existing_audio) if existing_audio else None
    if existing_path and existing_path.is_file() and not force_download and not explicit_url:
        mp3_path = existing_path
    else:
        mp3_path = audio_dir / f"{track_number:02d}-{slug}.mp3"

    if progress_cb:
        progress_cb("syncing", f"{step_idx}/{step_total} · Descargando audio: {title}", step_idx, step_total)

    yt_title = "(caché)"
    yt_channel = "(caché)"
    needs_download = force_download or bool(explicit_url) or not mp3_path.exists()
    if not needs_download:
        cached_duration = probe_duration(mp3_path)
        if cached_duration > MAX_TRACK_DURATION_S:
            print(
                f"Audio en caché inválido ({format_ts(cached_duration)}); "
                "se elimina y se vuelve a buscar."
            )
            _invalidate_track_audio(item_dir, track_number, mp3_path)
            if existing_path and existing_path != mp3_path:
                existing_path.unlink(missing_ok=True)
            needs_download = True
        else:
            print(f"Audio en caché: {mp3_path.name}")

    url: str | None = None
    if needs_download:
        if explicit_url:
            url = explicit_url
            yt_title = url
            yt_channel = "URL explícita"
            print(f"Descargando desde URL indicada: {url}")
        else:
            cand = search_youtube_url(artist, album_title, title)
            url = cand["resolved_url"]
            yt_title = cand.get("title") or title
            yt_channel = cand.get("channel") or cand.get("uploader") or "?"
            print(
                f"Audio seleccionado: {yt_title} | canal: {yt_channel} "
                f"| duración: {cand.get('duration')}s | {url}"
            )
        download_audio(url, mp3_path, force=True, quality=audio_quality)
        _clear_track_sync_cache(item_dir, track_number)

    duration = probe_duration(mp3_path)
    print(f"Duración exacta: {format_ts(duration)} ({duration:.2f}s)")
    if duration > MAX_TRACK_DURATION_S and not explicit_url:
        _invalidate_track_audio(item_dir, track_number, mp3_path)
        raise RuntimeError(
            f"El audio descargado para '{title}' dura {format_ts(duration)}: parece un vídeo "
            f"equivocado (máximo {format_ts(MAX_TRACK_DURATION_S)}). "
            "Se ha borrado el archivo inválido; indícale una URL de YouTube correcta."
        )
    if url:
        track["sourceUrl"] = url
        track["sourceTitle"] = yt_title
        track["sourceChannel"] = yt_channel

    if progress_cb:
        progress_cb("syncing", f"{step_idx}/{step_total} · Sincronizando letra ({provider_label}): {title}", step_idx, step_total)

    mp3_16k = sync_cache_dir / f"{track_number:02d}-{slug}-16k.mp3"
    prepare_16k_mp3(mp3_path, mp3_16k, force=force_download)

    pass1_json_path = sync_cache_dir / f"{track_number:02d}-{slug}-pass1.json"
    if pass1_json_path.exists() and not force_transcribe:
        pass1_resp = json.loads(pass1_json_path.read_text(encoding="utf-8"))
        print("Pasada 1 cargada de caché.")
    else:
        print(f"Ejecutando Pasada 1 con {provider_label}...")
        lang_p1 = forced_language or detect_whisper_language(track["lines"], list(range(len(track["lines"]))))
        pass1_resp = transcribe_audio(mp3_16k, prompt="", language=lang_p1, settings=settings)
        words_try = extract_words(pass1_resp)
        if duration > 45.0 and len(words_try) < max(8, len(track["lines"])):
            print(f"Pasada 1 devolvió pocas palabras ({len(words_try)}); reintentando sin idioma forzado...")
            pass1_alt = transcribe_audio(mp3_16k, prompt="", language=None, settings=settings)
            if len(extract_words(pass1_alt)) > len(words_try):
                pass1_resp = pass1_alt
        sync_cache_dir.mkdir(parents=True, exist_ok=True)
        pass1_json_path.write_text(json.dumps(pass1_resp, ensure_ascii=False, indent=2), encoding="utf-8")

    words_p1 = extract_words(pass1_resp)
    print(f"Pasada 1: {len(words_p1)} palabras transcritas.")

    alignments = align_lines_to_words(track["lines"], words_p1)
    alignments, pass_used = refine_low_confidence_windows(
        track["lines"],
        alignments,
        mp3_16k,
        duration,
        sync_cache_dir,
        slug,
        track_number,
        force_transcribe=force_transcribe,
        forced_language=forced_language,
        settings=settings,
    )

    calibrated = finalize_timestamps(track["lines"], alignments, pass_used, duration)
    attach_word_timings(calibrated, words_p1)

    print("\n" + "=" * 96)
    print(f"CALIBRACIÓN {track_number:02d}. {title} ({len(calibrated)} versos)")
    print("=" * 96)
    print(f"{'#':>2} | {'Inicio':>8} | {'Fin':>8} | {'Conf':>4} | {'P':>1} | {'Letra':<36} | Match Whisper")
    print("-" * 96)
    for idx, item in enumerate(calibrated, start=1):
        lyric_short = (item["text"][:33] + "...") if len(item["text"]) > 36 else item["text"]
        match_short = (item["_match"][:24] + "...") if len(item["_match"]) > 27 else item["_match"]
        print(
            f"{idx:2d} | {format_ts(item['start']):>8} | {format_ts(item['end']):>8} | "
            f"{item['confidence']:.2f} | {item['_pass']} | {lyric_short:<36} | {match_short}"
        )

    rel_audio = str(mp3_path.relative_to(item_dir)).replace("\\", "/")
    track["audio"] = rel_audio
    track["duration"] = round(duration, 3)
    track["lines"] = [
        {
            "text": item["text"],
            "section": item["section"],
            "sectionStart": item["sectionStart"],
            "start": item["start"],
            "end": item["end"],
            "confidence": item["confidence"],
            "words": item.get("words") or [],
        }
        for item in calibrated
    ]
    _atomic_write_json(meta_path, item_data)
    print(f"\nGuardado en {meta_path}")

    total_lines = len(calibrated)
    anchored_lines = sum(1 for item in calibrated if item["_match"] != "(interpolado)")
    pass2_rescued = sum(1 for item in calibrated if item["_pass"] == 2)
    avg_conf = (sum(item["confidence"] for item in calibrated) / total_lines) if total_lines else 0.0
    anomalies = 0
    for i in range(total_lines - 1):
        dt = calibrated[i + 1]["start"] - calibrated[i]["start"]
        wc = len(calibrated[i]["text"].split())
        if (wc >= 4 and dt < 0.9) or (wc >= 2 and dt < 0.4):
            anomalies += 1
    return {
        "number": track_number,
        "title": title,
        "yt_title": yt_title,
        "channel": yt_channel,
        "duration": duration,
        "total_lines": total_lines,
        "anchored_lines": anchored_lines,
        "pass2_rescued": pass2_rescued,
        "avg_conf": avg_conf,
        "anomalies": anomalies,
    }


def sync_item_all(
    item_id: str,
    start_track: int = 1,
    only_unsynced: bool = False,
    force_download: bool = False,
    force_transcribe: bool = False,
    progress_cb: ProgressCallback | None = None,
) -> list[dict]:
    """Sincroniza todas las pistas (o solo las pendientes) de un ítem."""
    meta_path = ITEMS_DIR / item_id / "meta.json"
    if not meta_path.exists():
        raise FileNotFoundError(f"No existe el ítem '{item_id}' en la biblioteca.")

    item_data = json.loads(meta_path.read_text(encoding="utf-8"))
    target_tracks = [
        t for t in item_data.get("tracks", [])
        if t.get("number", 0) >= start_track
        and (not only_unsynced or not _is_track_synced(t))
        and len(t.get("lines", [])) > 0
    ]

    summary: list[dict] = []
    errors: list[dict] = []
    total = len(target_tracks)
    for idx, t in enumerate(target_tracks, start=1):
        num = t["number"]
        print(f"\n>>> Sincronizando pista {num:02d} ({idx}/{total})...")
        try:
            stats = sync_item_track(
                item_id=item_id,
                track_number=num,
                force_download=force_download,
                force_transcribe=force_transcribe,
                progress_cb=progress_cb,
                step_idx=idx,
                step_total=total,
            )
            summary.append(stats)
        except Exception as exc:  # noqa: BLE001 - una pista mala no debe tumbar el álbum
            print(f"!!! Pista {num:02d} falló: {exc}")
            errors.append({"track": num, "title": t.get("title"), "error": str(exc)})
            if progress_cb:
                progress_cb(
                    "syncing",
                    f"{idx}/{total} · Falló pista {num:02d}: {exc}",
                    idx,
                    total,
                )

    return {"summary": summary, "errors": errors}


def backfill_word_timings(item_id: str | None = None) -> dict:
    """Añade timings por palabra a pistas ya guardadas sin re-transcribir (usa caché pass1)."""
    if item_id:
        item_dirs = [ITEMS_DIR / item_id]
    elif ITEMS_DIR.is_dir():
        item_dirs = sorted(p for p in ITEMS_DIR.iterdir() if (p / "meta.json").is_file())
    else:
        item_dirs = []

    items_updated = 0
    tracks_total = 0
    with_cache = 0
    proportional = 0

    for item_dir in item_dirs:
        meta_path = item_dir / "meta.json"
        if not meta_path.is_file():
            continue
        try:
            item_data = json.loads(meta_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue

        changed = False
        for track in item_data.get("tracks", []):
            lines = track.get("lines") or []
            if not lines:
                continue
            number = track.get("number", 1)
            cache_dir = item_dir / "sync_cache"
            candidates = (
                sorted(cache_dir.glob(f"{number:02d}-*-pass1.json"))
                if cache_dir.is_dir()
                else []
            )
            words = None
            if candidates:
                try:
                    resp = json.loads(candidates[0].read_text(encoding="utf-8"))
                    words = extract_words(resp)
                    if words:
                        with_cache += 1
                except (OSError, json.JSONDecodeError):
                    words = None
            if not words:
                proportional += 1
            attach_word_timings(lines, words)
            track["lines"] = lines
            tracks_total += 1
            changed = True

        if changed:
            _atomic_write_json(meta_path, item_data)
            items_updated += 1

    return {
        "items": items_updated,
        "tracks": tracks_total,
        "with_cache": with_cache,
        "proportional": proportional,
    }


def _split_words_into_lines(words: list[dict], max_words: int = 12, pause_gap: float = 0.45) -> list[dict]:
    """Divide una secuencia de palabras de Whisper en versos manejables usando pausas naturales."""
    if not words:
        return []
    groups: list[list[dict]] = [[words[0]]]
    for w in words[1:]:
        prev = groups[-1][-1]
        gap = float(w["start"]) - float(prev["end"])
        sentence_end = bool(re.search(r"[.!?…][\"'”’)]?$", str(prev["word"]).strip()))
        if gap >= pause_gap or len(groups[-1]) >= max_words or sentence_end:
            groups.append([w])
        else:
            groups[-1].append(w)

    lines: list[dict] = []
    for grp in groups:
        txt = " ".join(str(x["word"]).strip() for x in grp).strip()
        if not txt:
            continue
        lines.append({
            "text": txt,
            "start": round(max(0.0, float(grp[0]["start"])), 3),
            "end": round(max(float(grp[0]["start"]) + 0.2, float(grp[-1]["end"])), 3),
        })
    return lines


def whisper_response_to_draft_lines(resp: dict, duration: float) -> list[dict]:
    """Convierte la salida de Whisper en un borrador de versos con tiempos listos para editar."""
    segments = resp.get("segments") or []
    words = extract_words(resp)
    draft: list[dict] = []

    if segments:
        for seg in segments:
            seg_text = (seg.get("text") or "").strip()
            if not seg_text:
                continue
            s_start = max(0.0, float(seg.get("start", 0.0)))
            s_end = min(duration, max(s_start + 0.2, float(seg.get("end", s_start + 1.0))))
            seg_words = [
                w for w in words
                if w["start"] >= s_start - 0.15 and w["end"] <= s_end + 0.15
            ]
            if len(seg_text.split()) > 14 and len(seg_words) >= 6:
                for chunk in _split_words_into_lines(seg_words):
                    draft.append(chunk)
            else:
                draft.append({
                    "text": seg_text,
                    "start": round(s_start, 3),
                    "end": round(s_end, 3),
                })
    elif words:
        draft.extend(_split_words_into_lines(words))

    out: list[dict] = []
    prev_start = -0.15
    for idx, item in enumerate(draft):
        st = max(0.0, float(item["start"]))
        floor = prev_start + 0.12
        if out:
            floor = max(floor, out[-1]["end"] + 0.02)
        if st < floor:
            st = floor
        st = min(st, max(0.0, duration - 0.2))
        en = min(duration, max(st + 0.2, float(item["end"])))
        prev_start = st
        out.append({
            "text": item["text"],
            "section": "Transcripción" if idx == 0 else "Transcripción",
            "sectionStart": idx == 0,
            "start": round(st, 3),
            "end": round(en, 3),
            "confidence": 0.85,
        })
    attach_word_timings(out, words)
    return out


def transcribe_item_track_draft(
    item_id: str,
    track_number: int,
    explicit_url: str | None = None,
    force_transcribe: bool = False,
    progress_cb: ProgressCallback | None = None,
) -> dict:
    """Transcribe con Whisper una pista sin letra previa y guarda versos con tiempos."""
    item_dir = ITEMS_DIR / item_id
    meta_path = item_dir / "meta.json"
    if not meta_path.exists():
        raise FileNotFoundError(f"No existe el ítem '{item_id}' en la biblioteca.")

    item_data = json.loads(meta_path.read_text(encoding="utf-8"))
    track = next((t for t in item_data.get("tracks", []) if t.get("number") == track_number), None)
    if not track:
        raise ValueError(f"No existe la pista {track_number} en '{item_id}'.")

    settings = load_settings()
    ready, provider_label, reason = is_transcription_configured(settings)
    if not ready:
        raise RuntimeError(reason)

    artist = item_data.get("artist", "")
    album_title = item_data.get("title", "") if item_data.get("type") == "album" else ""
    title = track["title"]
    slug = sanitize_name(title) or f"track-{track_number}"
    audio_quality = (settings.get("audio") or {}).get("quality") or "192K"
    pref_lang = (settings.get("whisper") or {}).get("language") or "auto"
    forced_language = None if pref_lang == "auto" else pref_lang

    existing_audio = track.get("audio")
    existing_path = (item_dir / existing_audio) if existing_audio else None
    if existing_path and existing_path.is_file() and not explicit_url:
        mp3_path = existing_path
    else:
        mp3_path = item_dir / "audio" / f"{track_number:02d}-{slug}.mp3"

    needs_download = bool(explicit_url) or not mp3_path.is_file()
    if not needs_download:
        cached_duration = probe_duration(mp3_path)
        if cached_duration > MAX_TRACK_DURATION_S:
            print(
                f"Audio en caché inválido ({format_ts(cached_duration)}); "
                "se elimina y se vuelve a buscar."
            )
            _invalidate_track_audio(item_dir, track_number, mp3_path)
            if existing_path and existing_path != mp3_path:
                existing_path.unlink(missing_ok=True)
            needs_download = True

    url: str | None = None
    yt_title = "(caché)"
    yt_channel = "(caché)"
    if needs_download:
        if progress_cb:
            progress_cb("syncing", f"Descargando audio: {title}", 1, 2)
        if explicit_url:
            url = explicit_url
            yt_title = url
            yt_channel = "URL explícita"
        else:
            cand = search_youtube_url(artist, album_title, title)
            url = cand["resolved_url"]
            yt_title = cand.get("title") or title
            yt_channel = cand.get("channel") or cand.get("uploader") or "?"
        download_audio(url, mp3_path, force=True, quality=audio_quality)
        _clear_track_sync_cache(item_dir, track_number)

    duration = probe_duration(mp3_path)
    if duration > MAX_TRACK_DURATION_S and not explicit_url:
        _invalidate_track_audio(item_dir, track_number, mp3_path)
        raise RuntimeError(
            f"El audio descargado para '{title}' dura {format_ts(duration)}: parece un vídeo "
            f"equivocado (máximo {format_ts(MAX_TRACK_DURATION_S)}). "
            "Se ha borrado el archivo inválido; indícale una URL de YouTube correcta."
        )
    if url:
        track["sourceUrl"] = url
        track["sourceTitle"] = yt_title
        track["sourceChannel"] = yt_channel
    if progress_cb:
        progress_cb("transcribing", f"Transcribiendo ({provider_label}): {title}", 2, 2)

    sync_cache_dir = item_dir / "sync_cache"
    mp3_16k = sync_cache_dir / f"{track_number:02d}-{slug}-16k.mp3"
    prepare_16k_mp3(mp3_path, mp3_16k)

    draft_json_path = sync_cache_dir / f"{track_number:02d}-{slug}-draft.json"
    if draft_json_path.exists() and not force_transcribe:
        resp = json.loads(draft_json_path.read_text(encoding="utf-8"))
    else:
        if forced_language:
            resp = transcribe_audio(mp3_16k, prompt="", language=forced_language, settings=settings)
        else:
            print("Transcribiendo por ventanas para conservar los idiomas originales...")
            resp = transcribe_audio_multilingual(mp3_16k, prompt="", settings=settings)
        sync_cache_dir.mkdir(parents=True, exist_ok=True)
        draft_json_path.write_text(json.dumps(resp, ensure_ascii=False, indent=2), encoding="utf-8")

    draft_lines = whisper_response_to_draft_lines(resp, duration)
    track["audio"] = str(mp3_path.relative_to(item_dir)).replace("\\", "/")
    track["duration"] = round(duration, 3)
    track["lines"] = draft_lines
    _atomic_write_json(meta_path, item_data)
    return item_data
