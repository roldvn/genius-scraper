import subprocess
import tempfile
from pathlib import Path

from genius_scraper.library import get_item, resolve_media_path

STORY_WIDTH = 1080
STORY_HEIGHT = 1920
MAX_SHARE_DURATION_S = 30.0
MAX_IMAGE_BYTES = 15 * 1024 * 1024


def _probe_duration(path: Path) -> float:
    proc = subprocess.run(
        [
            "ffprobe",
            "-v", "error",
            "-show_entries", "format=duration",
            "-of", "default=noprint_wrappers=1:nokey=1",
            str(path),
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    return float(proc.stdout.strip())


def create_story_video(
    item_id: str,
    track_number: int,
    image_bytes: bytes,
    start: float,
    duration: float,
    width: int = STORY_WIDTH,
    height: int = STORY_HEIGHT,
) -> bytes:
    """Combina una imagen (la que genere el diseñador) con un fragmento de audio en un MP4 9:16."""
    item = get_item(item_id)
    if item is None:
        raise KeyError(f"Ítem no encontrado: {item_id}")

    track = next(
        (t for t in item.get("tracks") or [] if t.get("number") == track_number),
        None,
    )
    if track is None:
        raise LookupError(f"Pista {track_number} no encontrada.")

    audio_rel = track.get("audio")
    if not audio_rel:
        raise ValueError("La pista no tiene audio descargado.")
    audio_path = resolve_media_path(item_id, audio_rel)
    if audio_path is None or not audio_path.is_file():
        raise ValueError("No se encontró el archivo de audio de la pista.")

    if not image_bytes:
        raise ValueError("Falta la imagen de la historia.")
    if len(image_bytes) > MAX_IMAGE_BYTES:
        raise ValueError("La imagen supera el límite de 15 MB.")

    audio_duration = _probe_duration(audio_path)
    start_f = max(0.0, float(start or 0.0))
    if start_f >= audio_duration:
        raise ValueError("El inicio del fragmento está fuera del audio.")
    duration_f = float(duration or 0.0)
    duration_f = max(0.5, min(duration_f, MAX_SHARE_DURATION_S, audio_duration - start_f))

    width_i = max(360, min(int(width or STORY_WIDTH), 1440))
    height_i = max(640, min(int(height or STORY_HEIGHT), 2560))
    vf = (
        f"scale={width_i}:{height_i}:force_original_aspect_ratio=increase,"
        f"crop={width_i}:{height_i},setsar=1,format=yuv420p"
    )

    with tempfile.TemporaryDirectory(prefix="fonoteca-story-") as tmp:
        image_path = Path(tmp) / "frame.img"
        image_path.write_bytes(image_bytes)
        output_path = Path(tmp) / "story.mp4"
        cmd = [
            "ffmpeg", "-y", "-loglevel", "error",
            "-loop", "1", "-i", str(image_path),
            "-ss", f"{start_f:.3f}", "-t", f"{duration_f:.3f}", "-i", str(audio_path),
            "-filter_complex", f"[0:v]{vf}[v]",
            "-map", "[v]", "-map", "1:a",
            "-t", f"{duration_f:.3f}",
            "-r", "30",
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", "192k", "-ar", "44100", "-ac", "2",
            "-movflags", "+faststart",
            str(output_path),
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
        if proc.returncode != 0 or not output_path.is_file():
            raise RuntimeError(f"ffmpeg falló: {proc.stderr.strip()[:500]}")
        return output_path.read_bytes()
