import os
import re
import time
import unicodedata
from pathlib import Path

import requests

BASE_DIR = Path(__file__).resolve().parent.parent
ENV_PATH = BASE_DIR / ".env"

_SPOTIFY_TOKEN_CACHE: dict[str, object] = {"token": "", "expires_at": 0.0}


def _read_env_var(name: str) -> str:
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


def _norm_tokens(text: str) -> set[str]:
    norm = unicodedata.normalize("NFKD", text or "")
    ascii_text = "".join(ch for ch in norm if not unicodedata.combining(ch)).lower()
    ascii_text = re.sub(r"\([^)]*\)|\[[^\]]*\]", " ", ascii_text)
    return {tok for tok in re.findall(r"[a-z0-9]+", ascii_text) if len(tok) > 1 or tok.isdigit()}


def _match_score(target_artist: str, target_title: str, cand_artist: str, cand_title: str) -> float:
    ta = _norm_tokens(target_artist)
    tt = _norm_tokens(target_title)
    ca = _norm_tokens(cand_artist)
    ct = _norm_tokens(cand_title)
    if not tt or not ct:
        return 0.0

    title_overlap = len(tt & ct) / max(len(tt), 1)
    if title_overlap < 0.6:
        return 0.0

    artist_overlap = (len(ta & ca) / max(len(ta), 1)) if ta and ca else 0.0
    if ta and artist_overlap < 0.5:
        return 0.0

    extra_penalty = 0.08 * max(0, len(ct) - len(tt))
    return 0.6 * title_overlap + 0.4 * artist_overlap - extra_penalty


def fetch_spotify_oembed(spotify_url: str) -> dict | None:
    """Obtiene título y carátula oficial de Spotify usando su endpoint público oEmbed."""
    if not spotify_url or "open.spotify.com" not in spotify_url:
        return None
    try:
        resp = requests.get(
            "https://open.spotify.com/oembed",
            params={"url": spotify_url},
            timeout=10,
        )
        if resp.status_code != 200:
            return None
        data = resp.json()
        thumb = data.get("thumbnail_url")
        if not thumb:
            return None
        return {
            "title": data.get("title") or "",
            "thumbnailUrl": thumb,
        }
    except (requests.RequestException, ValueError):
        return None


def _get_spotify_access_token() -> str:
    now = time.time()
    cached = _SPOTIFY_TOKEN_CACHE.get("token")
    if cached and now < float(_SPOTIFY_TOKEN_CACHE.get("expires_at") or 0.0):
        return str(cached)

    client_id = _read_env_var("SPOTIFY_CLIENT_ID")
    client_secret = _read_env_var("SPOTIFY_CLIENT_SECRET")
    if not client_id or not client_secret:
        return ""

    try:
        resp = requests.post(
            "https://accounts.spotify.com/api/token",
            data={"grant_type": "client_credentials"},
            auth=(client_id, client_secret),
            timeout=10,
        )
        if resp.status_code != 200:
            return ""
        payload = resp.json()
        token = payload.get("access_token") or ""
        expires_in = int(payload.get("expires_in") or 3600)
        if token:
            _SPOTIFY_TOKEN_CACHE["token"] = token
            _SPOTIFY_TOKEN_CACHE["expires_at"] = now + max(60, expires_in - 60)
        return token
    except (requests.RequestException, ValueError):
        return ""


def fetch_spotify_cover(artist: str, title: str, kind: str = "album") -> str | None:
    """Busca la carátula en la API de Spotify si SPOTIFY_CLIENT_ID/SECRET están configurados."""
    token = _get_spotify_access_token()
    if not token:
        return None

    sp_type = "album" if kind == "album" else "track"
    query = f"{artist} {title}".strip()
    if not query:
        return None

    try:
        resp = requests.get(
            "https://api.spotify.com/v1/search",
            headers={"Authorization": f"Bearer {token}"},
            params={"q": query, "type": sp_type, "limit": 5},
            timeout=10,
        )
        if resp.status_code != 200:
            return None
        payload = resp.json()
    except (requests.RequestException, ValueError):
        return None

    items = ((payload.get(f"{sp_type}s") or {}).get("items")) or []
    best_url = None
    best_score = 0.65

    for entry in items:
        cand_title = entry.get("name") or ""
        artists = entry.get("artists") or []
        cand_artist = " ".join(a.get("name") or "" for a in artists)
        score = _match_score(artist, title, cand_artist, cand_title)
        if score <= best_score:
            continue
        images = (
            entry.get("images")
            if sp_type == "album"
            else ((entry.get("album") or {}).get("images") or [])
        )
        if images:
            best_score = score
            best_url = images[0].get("url")

    return best_url


def fetch_deezer_cover(artist: str, title: str, kind: str = "album") -> str | None:
    """Busca carátula oficial de streaming en alta resolución (1000x1000) vía API pública de Deezer."""
    query = f"{artist} {title}".strip()
    if not query:
        return None

    endpoint = "https://api.deezer.com/search/album" if kind == "album" else "https://api.deezer.com/search/track"
    try:
        resp = requests.get(endpoint, params={"q": query, "limit": 5}, timeout=10)
        if resp.status_code != 200:
            return None
        payload = resp.json()
    except (requests.RequestException, ValueError):
        return None

    best_url = None
    best_score = 0.65

    for entry in payload.get("data") or []:
        cand_title = entry.get("title") or ""
        cand_artist = (entry.get("artist") or {}).get("name") or ""
        score = _match_score(artist, title, cand_artist, cand_title)
        if score <= best_score:
            continue
        cover = (
            entry.get("cover_xl") or entry.get("cover_big")
            if kind == "album"
            else ((entry.get("album") or {}).get("cover_xl") or (entry.get("album") or {}).get("cover_big"))
        )
        if cover:
            best_score = score
            best_url = cover

    return best_url


def resolve_best_cover_url(
    artist: str,
    title: str,
    kind: str = "album",
    spotify_url: str | None = None,
    genius_cover_url: str | None = None,
) -> str | None:
    """Resuelve la mejor portada disponible: Spotify oEmbed -> Spotify API -> Deezer HD -> Genius."""
    if spotify_url:
        oembed = fetch_spotify_oembed(spotify_url)
        if oembed and oembed.get("thumbnailUrl"):
            return oembed["thumbnailUrl"]

    sp_cover = fetch_spotify_cover(artist, title, kind=kind)
    if sp_cover:
        return sp_cover

    dz_cover = fetch_deezer_cover(artist, title, kind=kind)
    if dz_cover:
        return dz_cover

    return genius_cover_url
