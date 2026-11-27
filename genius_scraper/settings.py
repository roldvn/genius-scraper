import copy
import importlib.util
import json
import os
from pathlib import Path
from typing import Any

BASE_DIR = Path(__file__).resolve().parent.parent
ENV_PATH = BASE_DIR / ".env"
LIBRARY_DIR = BASE_DIR / "library"
SETTINGS_PATH = LIBRARY_DIR / "settings.json"

DEFAULT_SETTINGS: dict[str, Any] = {
    "whisper": {
        "provider": "groq",
        "groqApiKey": "",
        "groqModel": "whisper-large-v3",
        "groqTextModel": "openai/gpt-oss-120b",
        "openaiBaseUrl": "https://api.openai.com/v1",
        "openaiApiKey": "",
        "openaiModel": "whisper-1",
        "localModel": "small",
        "localDevice": "auto",
        "localComputeType": "auto",
        "language": "auto",
    },
    "spotify": {
        "clientId": "",
        "clientSecret": "",
    },
    "audio": {
        "quality": "192K",
        "coverSource": "auto",
    },
    "player": {
        "defaultOffset": 0.0,
        "autoAdvance": True,
        "defaultFullMode": False,
    },
}

VALID_PROVIDERS = {"groq", "openai", "local"}
VALID_LANGUAGES = {"auto", "es", "en", "fr", "pt", "it", "de"}
VALID_LOCAL_MODELS = {"tiny", "base", "small", "medium", "large-v3", "large-v3-turbo"}
VALID_LOCAL_DEVICES = {"auto", "cpu", "cuda"}
VALID_COMPUTE_TYPES = {"auto", "int8", "float16", "float32"}
VALID_QUALITIES = {"128K", "192K", "320K"}
VALID_COVER_SOURCES = {"auto", "spotify", "deezer", "genius"}


def read_env_var(name: str) -> str:
    """Lee una variable de entorno desde os.environ o el archivo .env."""
    val = os.environ.get(name)
    if val:
        return val.strip()
    if ENV_PATH.exists():
        for raw_line in ENV_PATH.read_text(encoding="utf-8").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            if key.strip() == name:
                cleaned = value.strip().strip('"').strip("'")
                if cleaned:
                    return cleaned
    return ""


def _deep_merge(base: dict, override: dict) -> dict:
    out = copy.deepcopy(base)
    for k, v in (override or {}).items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _deep_merge(out[k], v)
        else:
            out[k] = v
    return out


def _sanitize_settings(raw: dict) -> dict:
    s = _deep_merge(DEFAULT_SETTINGS, raw)
    w = s["whisper"]
    if w.get("provider") not in VALID_PROVIDERS:
        w["provider"] = "groq"
    if w.get("language") not in VALID_LANGUAGES:
        w["language"] = "auto"
    if w.get("localModel") not in VALID_LOCAL_MODELS:
        w["localModel"] = "small"
    if w.get("localDevice") not in VALID_LOCAL_DEVICES:
        w["localDevice"] = "auto"
    if w.get("localComputeType") not in VALID_COMPUTE_TYPES:
        w["localComputeType"] = "auto"
    w["groqModel"] = str(w.get("groqModel") or "whisper-large-v3").strip()
    w["groqTextModel"] = str(w.get("groqTextModel") or "openai/gpt-oss-120b").strip()
    w["openaiBaseUrl"] = str(w.get("openaiBaseUrl") or "https://api.openai.com/v1").strip().rstrip("/")
    w["openaiModel"] = str(w.get("openaiModel") or "whisper-1").strip()
    w["groqApiKey"] = str(w.get("groqApiKey") or "").strip()
    w["openaiApiKey"] = str(w.get("openaiApiKey") or "").strip()

    sp = s["spotify"]
    sp["clientId"] = str(sp.get("clientId") or "").strip()
    sp["clientSecret"] = str(sp.get("clientSecret") or "").strip()

    aud = s["audio"]
    if aud.get("quality") not in VALID_QUALITIES:
        aud["quality"] = "192K"
    if aud.get("coverSource") not in VALID_COVER_SOURCES:
        aud["coverSource"] = "auto"

    pl = s["player"]
    try:
        offset = float(pl.get("defaultOffset", 0.0))
    except (TypeError, ValueError):
        offset = 0.0
    pl["defaultOffset"] = round(max(-5.0, min(5.0, offset)), 1)
    pl["autoAdvance"] = bool(pl.get("autoAdvance", True))
    pl["defaultFullMode"] = bool(pl.get("defaultFullMode", False))
    return s


def load_settings() -> dict[str, Any]:
    """Carga la configuración desde library/settings.json combinada con valores por defecto."""
    if not SETTINGS_PATH.is_file():
        return copy.deepcopy(DEFAULT_SETTINGS)
    try:
        stored = json.loads(SETTINGS_PATH.read_text(encoding="utf-8"))
    except (ValueError, OSError):
        return copy.deepcopy(DEFAULT_SETTINGS)
    if not isinstance(stored, dict):
        return copy.deepcopy(DEFAULT_SETTINGS)
    return _sanitize_settings(stored)


def _is_masked_or_empty(val: Any) -> bool:
    if not isinstance(val, str):
        return True
    cleaned = val.strip()
    return not cleaned or cleaned.startswith("••") or "..." in cleaned


def save_settings(patch: dict[str, Any]) -> dict[str, Any]:
    """Actualiza library/settings.json de forma atómica preservando secretos no modificados."""
    current = load_settings()
    patch_copy = copy.deepcopy(patch or {})

    w_patch = patch_copy.get("whisper")
    if isinstance(w_patch, dict):
        if patch_copy.pop("clearGroqApiKey", False) or w_patch.pop("clearGroqApiKey", False):
            w_patch["groqApiKey"] = ""
        elif _is_masked_or_empty(w_patch.get("groqApiKey")):
            w_patch["groqApiKey"] = current["whisper"]["groqApiKey"]

        if patch_copy.pop("clearOpenaiApiKey", False) or w_patch.pop("clearOpenaiApiKey", False):
            w_patch["openaiApiKey"] = ""
        elif _is_masked_or_empty(w_patch.get("openaiApiKey")):
            w_patch["openaiApiKey"] = current["whisper"]["openaiApiKey"]

    sp_patch = patch_copy.get("spotify")
    if isinstance(sp_patch, dict):
        if patch_copy.pop("clearSpotifySecret", False) or sp_patch.pop("clearSpotifySecret", False):
            sp_patch["clientSecret"] = ""
        elif _is_masked_or_empty(sp_patch.get("clientSecret")):
            sp_patch["clientSecret"] = current["spotify"]["clientSecret"]

    merged = _sanitize_settings(_deep_merge(current, patch_copy))
    LIBRARY_DIR.mkdir(parents=True, exist_ok=True)
    tmp_path = SETTINGS_PATH.with_suffix(".json.tmp")
    tmp_path.write_text(json.dumps(merged, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp_path, SETTINGS_PATH)
    return merged


def detect_local_whisper() -> dict[str, Any]:
    """Detecta si faster-whisper o openai-whisper están instalados en el entorno Python."""
    if importlib.util.find_spec("faster_whisper") is not None:
        return {"installed": True, "engine": "faster-whisper"}
    if importlib.util.find_spec("whisper") is not None:
        return {"installed": True, "engine": "openai-whisper"}
    return {"installed": False, "engine": None}


def get_effective_groq_key(settings: dict[str, Any] | None = None) -> tuple[str, str]:
    s = settings or load_settings()
    stored = (s.get("whisper") or {}).get("groqApiKey") or ""
    if stored:
        return stored, "settings"
    env_val = read_env_var("GROQ_API_KEY")
    if env_val:
        return env_val, "env"
    return "", "none"


def get_effective_openai_key(settings: dict[str, Any] | None = None) -> tuple[str, str]:
    s = settings or load_settings()
    stored = (s.get("whisper") or {}).get("openaiApiKey") or ""
    if stored:
        return stored, "settings"
    env_val = read_env_var("OPENAI_API_KEY")
    if env_val:
        return env_val, "env"
    return "", "none"


def get_effective_spotify_credentials(settings: dict[str, Any] | None = None) -> tuple[str, str, str]:
    s = settings or load_settings()
    sp = s.get("spotify") or {}
    cid = sp.get("clientId") or ""
    csec = sp.get("clientSecret") or ""
    if cid and csec:
        return cid, csec, "settings"
    env_id = read_env_var("SPOTIFY_CLIENT_ID")
    env_sec = read_env_var("SPOTIFY_CLIENT_SECRET")
    if env_id and env_sec:
        return env_id, env_sec, "env"
    return "", "", "none"


def _mask_secret(secret: str) -> str:
    if not secret:
        return ""
    if len(secret) <= 8:
        return "••••••••"
    return f"{secret[:4]}••••{secret[-4:]}"


def is_transcription_configured(settings: dict[str, Any] | None = None) -> tuple[bool, str, str]:
    """Devuelve (listo, etiqueta_motor, motivo_si_no_listo)."""
    s = settings or load_settings()
    w = s.get("whisper") or {}
    provider = w.get("provider") or "groq"

    if provider == "groq":
        key, _ = get_effective_groq_key(s)
        model = w.get("groqModel") or "whisper-large-v3"
        if not key:
            return False, f"Groq ({model})", "Falta GROQ_API_KEY en Ajustes o en .env."
        return True, f"Groq · {model}", ""

    if provider == "openai":
        base_url = (w.get("openaiBaseUrl") or "").strip()
        model = w.get("openaiModel") or "whisper-1"
        if not base_url:
            return False, "API OpenAI", "Falta la URL base de la API OpenAI-compatible."
        key, _ = get_effective_openai_key(s)
        is_official = "api.openai.com" in base_url.lower()
        if is_official and not key:
            return False, f"OpenAI · {model}", "Falta la clave API de OpenAI."
        host_label = "OpenAI" if is_official else "API local/custom"
        return True, f"{host_label} · {model}", ""

    if provider == "local":
        local_info = detect_local_whisper()
        model = w.get("localModel") or "small"
        if not local_info["installed"]:
            return (
                False,
                f"Local ({model})",
                "No está instalado faster-whisper ni openai-whisper (ejecuta: uv add faster-whisper).",
            )
        return True, f"Local ({local_info['engine']} · {model})", ""

    return False, "Whisper", f"Proveedor desconocido: {provider}"


def get_public_settings() -> dict[str, Any]:
    """Devuelve la configuración segura para el frontend (sin exponer claves en texto claro)."""
    s = load_settings()
    groq_key, groq_source = get_effective_groq_key(s)
    openai_key, openai_source = get_effective_openai_key(s)
    sp_id, sp_sec, sp_source = get_effective_spotify_credentials(s)
    local_info = detect_local_whisper()
    ready, label, reason = is_transcription_configured(s)

    public = copy.deepcopy(s)
    public["whisper"]["groqApiKey"] = ""
    public["whisper"]["openaiApiKey"] = ""
    public["spotify"]["clientSecret"] = ""
    if not public["spotify"]["clientId"] and sp_id:
        public["spotify"]["clientId"] = sp_id

    public["status"] = {
        "syncReady": ready,
        "syncProviderLabel": label,
        "syncErrorReason": reason,
        "hasGroqApiKey": bool(groq_key),
        "groqApiKeySource": groq_source,
        "groqApiKeyHint": _mask_secret(groq_key),
        "hasOpenaiApiKey": bool(openai_key),
        "openaiApiKeySource": openai_source,
        "openaiApiKeyHint": _mask_secret(openai_key),
        "hasSpotifyCredentials": bool(sp_id and sp_sec),
        "spotifySource": sp_source,
        "spotifySecretHint": _mask_secret(sp_sec),
        "localWhisper": local_info,
    }
    return public
