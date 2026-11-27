import json
import re
import unicodedata

import requests

from genius_scraper.settings import get_effective_groq_key, load_settings

GROQ_CHAT_URL = "https://api.groq.com/openai/v1/chat/completions"
DEFAULT_TEXT_MODEL = "openai/gpt-oss-120b"
FALLBACK_TEXT_MODELS = [
    "openai/gpt-oss-20b",
    "qwen/qwen3.8-27b",
    "allam-2-7b",
]

SYSTEM_PROMPT = """Eres un editor experto de letras de canciones para Genius.

Recibirás una transcripción numerada línea a línea. NO debes reescribir la letra: solo clasificar cada línea en secciones.

Devuelve SOLO un JSON válido con esta forma exacta:
{"sections":[{"name":"Intro","lines":[1]},{"name":"Verso 1","lines":[2,3,4]},{"name":"Estribillo","lines":[5,6,7]}]}

Reglas:
- Usa los números de línea de la transcripción. No incluyas el texto de la letra en el JSON.
- Cada número del 1 al total debe aparecer EXACTAMENTE UNA VEZ, sin omitir, duplicar ni inventar.
- Mantén el orden original: los números dentro de cada sección deben ir en orden ascendente.
- El nombre de la sección va sin corchetes: "Verso 1", "Estribillo", "Puente", "Intro", "Outro", etc.
- El [Estribillo] es el bloque corto (2-4 líneas) que se ALTERNA con los versos: verso → estribillo → verso → estribillo.
- Si un bloque repetido aparece solo al final, seguido, es "Puente" o "Outro", no "Estribillo".
- No metas versos dentro del estribillo ni líneas del estribillo dentro de un verso.
- Si el estribillo se repite dos veces seguidas, puedes agrupar ambas repeticiones en una sola sección.
- Usa las PISTAS DE REPETICIÓN si te las doy para decidir qué es estribillo y qué es puente.
- No incluyas markdown, explicaciones ni comentarios. Solo el JSON."""


def _clean_model_output(text: str) -> str:
    cleaned = (text or "").strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```[a-zA-Z0-9_-]*\s*\n?", "", cleaned)
        cleaned = re.sub(r"\n?```\s*$", "", cleaned)
    return cleaned.strip()


def _norm_repeat(text: str) -> str:
    normalized = unicodedata.normalize("NFKD", (text or "").lower())
    normalized = "".join(ch for ch in normalized if not unicodedata.combining(ch))
    normalized = re.sub(r"[^a-z0-9]+", " ", normalized)
    return re.sub(r"\s+", " ", normalized).strip()


def _repetition_hints(raw_text: str, max_hints: int = 2) -> str:
    """Detecta bloques de 3-5 líneas con al menos 3 apariciones exactas."""
    lines = [line.strip() for line in (raw_text or "").splitlines() if line.strip()]
    norm = [_norm_repeat(line) for line in lines]
    total = len(lines)
    found: list[dict] = []

    for length in (5, 4, 3):
        if length > total:
            continue
        groups: dict[tuple, list[int]] = {}
        for i in range(0, total - length + 1):
            key = tuple(norm[i : i + length])
            if any(not part for part in key):
                continue
            groups.setdefault(key, []).append(i)
        for positions in groups.values():
            starts = [positions[0]]
            for pos in positions[1:]:
                if pos >= starts[-1] + length:
                    starts.append(pos)
            if len(starts) < 3:
                continue
            found.append(
                {
                    "length": length,
                    "count": len(starts),
                    "starts": starts,
                    "lines": lines[positions[0] : positions[0] + length],
                    "at_end": all(start >= total * 0.55 for start in starts),
                }
            )

    found.sort(key=lambda item: (-item["count"], -item["length"], item["starts"][0]))
    picked: list[dict] = []
    for item in found:
        overlaps = False
        for prev in picked:
            if any(
                abs(item["starts"][0] - prev_start) < max(item["length"], prev["length"])
                for prev_start in prev["starts"]
            ):
                overlaps = True
                break
        if overlaps:
            continue
        picked.append(item)
        if len(picked) >= max_hints:
            break

    if not picked:
        return ""

    parts: list[str] = []
    for item in picked:
        positions = ", ".join(str(start + 1) for start in item["starts"])
        location = "al final" if item["at_end"] else "intercalado entre versos"
        descriptor = (
            f'- Bloque de {item["length"]} líneas, {item["count"]} apariciones '
            f'(posiciones {positions}), {location}:\n  ' + " / ".join(item["lines"])
        )
        parts.append(descriptor)
    return "\n".join(parts)


def _numbered_lines(raw_text: str) -> list[str]:
    """Extrae las líneas de letra, ignorando encabezados [Sección] y líneas vacías."""
    lines: list[str] = []
    for raw in (raw_text or "").splitlines():
        line = raw.strip()
        if not line:
            continue
        if line.startswith("[") and line.endswith("]"):
            continue
        lines.append(line)
    return lines


def _parse_line_map(content: str, total: int) -> dict[int, str] | None:
    """Parsea el JSON del modelo y devuelve un mapa línea -> nombre de sección."""
    cleaned = _clean_model_output(content)
    data = None
    try:
        data = json.loads(cleaned)
    except json.JSONDecodeError:
        match = re.search(r"\{.*\}", cleaned, re.S)
        if match:
            try:
                data = json.loads(match.group(0))
            except json.JSONDecodeError:
                data = None
    if not isinstance(data, dict):
        return None
    raw_sections = data.get("sections")
    if not isinstance(raw_sections, list):
        return None

    line_name: dict[int, str] = {}
    for raw in raw_sections:
        if not isinstance(raw, dict):
            continue
        name = str(raw.get("name") or "Verso").strip().strip("[]").strip() or "Verso"
        numbers = raw.get("lines")
        if not isinstance(numbers, list):
            continue
        for value in numbers:
            try:
                num = int(value)
            except (TypeError, ValueError):
                continue
            if 1 <= num <= total and num not in line_name:
                line_name[num] = name

    if not line_name:
        return None

    assigned = sorted(line_name)
    for num in range(1, total + 1):
        if num in line_name:
            continue
        previous = max((n for n in assigned if n < num), default=None)
        if previous is not None:
            line_name[num] = line_name[previous]
        else:
            following = min((n for n in assigned if n > num), default=None)
            line_name[num] = line_name[following] if following is not None else "Verso"
    return line_name


def _render_line_map(line_name: dict[int, str], lines: list[str], total: int) -> str:
    """Agrupa líneas consecutivas por sección respetando el orden original."""
    blocks: list[tuple[str, list[int]]] = []
    current_name: str | None = None
    current_lines: list[int] = []
    for num in range(1, total + 1):
        name = line_name.get(num) or current_name or "Verso"
        if name != current_name:
            if current_lines:
                blocks.append((current_name or "Verso", current_lines))
            current_name = name
            current_lines = [num]
        else:
            current_lines.append(num)
    if current_lines:
        blocks.append((current_name or "Verso", current_lines))

    out: list[str] = []
    for name, numbers in blocks:
        out.append(f"[{name}]")
        for num in numbers:
            out.append(lines[num - 1])
        out.append("")
    return "\n".join(out).strip()


def format_lyrics_with_groq(
    raw_text: str,
    artist: str = "",
    title: str = "",
    settings: dict | None = None,
) -> str:
    """Clasifica una transcripción en secciones de Genius usando Groq y reconstruye la letra."""
    lines = _numbered_lines(raw_text)
    if not lines:
        raise ValueError("No hay texto para formatear.")
    lines = lines[:200]
    total = len(lines)

    s = settings or load_settings()
    key, _ = get_effective_groq_key(s)
    if not key:
        raise RuntimeError("Falta GROQ_API_KEY en Ajustes o en .env.")

    whisper = s.get("whisper") or {}
    preferred = str(whisper.get("groqTextModel") or DEFAULT_TEXT_MODEL).strip()
    models: list[str] = []
    for model in [preferred, *FALLBACK_TEXT_MODELS]:
        if model and model not in models:
            models.append(model)

    hints = _repetition_hints("\n".join(lines))
    hint_block = f"\nPISTAS DE REPETICIÓN DETECTADAS:\n{hints}\n" if hints else ""
    numbered_text = "\n".join(f"{index}: {line}" for index, line in enumerate(lines, 1))
    user_prompt = (
        f"Artista: {artist or '(desconocido)'}\n"
        f"Título: {title or '(desconocido)'}\n"
        f"{hint_block}"
        f"\nTRANSCRIPCIÓN NUMERADA:\n{numbered_text}"
    )
    messages = [
        {"role": "system", "content": SYSTEM_PROMPT},
        {"role": "user", "content": user_prompt},
    ]

    last_error = ""
    for model in models:
        try:
            response = requests.post(
                GROQ_CHAT_URL,
                headers={
                    "Authorization": f"Bearer {key}",
                    "Content-Type": "application/json",
                },
                json={
                    "model": model,
                    "temperature": 0.0,
                    "max_tokens": 3000,
                    "messages": messages,
                },
                timeout=120,
            )
        except requests.RequestException as exc:
            last_error = f"Error de red: {exc}"
            continue

        if response.status_code == 200:
            payload = response.json()
            try:
                content = payload["choices"][0]["message"]["content"]
            except (KeyError, IndexError, TypeError):
                content = ""
            line_map = _parse_line_map(content or "", total)
            if line_map:
                return _render_line_map(line_map, lines, total)
            last_error = f"El modelo {model} no devolvió una estructura válida."
            continue

        body = response.text[:300]
        last_error = f"HTTP {response.status_code}: {body}"
        lowered = body.lower()
        if response.status_code in (400, 404) and (
            "model" in lowered or "does not exist" in lowered or "decommission" in lowered
        ):
            continue
        if response.status_code >= 500:
            continue
        break

    raise RuntimeError(f"No se pudo formatear con Groq: {last_error}")
