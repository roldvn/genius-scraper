import json
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

BASE_DIR = Path(__file__).resolve().parent.parent
RUNS_FILE = BASE_DIR / "library" / "runs.json"
MAX_RUNS = 500


def _now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def _load_runs() -> list[dict[str, Any]]:
    try:
        data = json.loads(RUNS_FILE.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return []
    return data if isinstance(data, list) else []


def _duration_seconds(start: str | None, end: str | None) -> float | None:
    if not start or not end:
        return None
    try:
        a = datetime.fromisoformat(start)
        b = datetime.fromisoformat(end)
    except ValueError:
        return None
    return round((b - a).total_seconds(), 1)


class JobManager:
    """Gestor de trabajos en segundo plano con historial persistente de ejecuciones."""

    def __init__(self, max_workers: int = 2) -> None:
        self._executor = ThreadPoolExecutor(max_workers=max_workers, thread_name_prefix="genius-job")
        self._lock = threading.Lock()
        self._jobs: dict[str, dict[str, Any]] = {}
        self._history: list[dict[str, Any]] = _load_runs()

    def submit(
        self,
        kind: str,
        label: str,
        fn: Callable[[Callable[[str, str, int, int], None]], Any],
        item_id: str | None = None,
        artist: str | None = None,
        album: str | None = None,
    ) -> dict[str, Any]:
        job_id = uuid.uuid4().hex[:12]
        now = _now_iso()
        job = {
            "id": job_id,
            "kind": kind,
            "label": label,
            "status": "queued",
            "stage": "queued",
            "detail": "En cola...",
            "current": 0,
            "total": 1,
            "itemId": item_id,
            "artist": artist,
            "album": album,
            "error": None,
            "startedAt": now,
            "finishedAt": None,
            "durationSec": None,
            "createdAt": now,
            "updatedAt": now,
            "_ts": time.time(),
        }
        with self._lock:
            self._jobs[job_id] = job
            snapshot = self._public(job)

        def _progress(stage: str, detail: str, current: int, total: int) -> None:
            with self._lock:
                j = self._jobs.get(job_id)
                if not j:
                    return
                j["status"] = "running"
                j["stage"] = stage
                j["detail"] = detail
                j["current"] = current
                j["total"] = max(1, total)
                j["updatedAt"] = _now_iso()
                j["_ts"] = time.time()

        def _runner() -> None:
            with self._lock:
                j = self._jobs.get(job_id)
                if j:
                    j["status"] = "running"
                    j["stage"] = "starting"
                    j["detail"] = "Iniciando..."
                    j["updatedAt"] = _now_iso()
                    j["_ts"] = time.time()
            try:
                result = fn(_progress)
                with self._lock:
                    j = self._jobs.get(job_id)
                    if j:
                        if isinstance(result, dict) and result.get("id"):
                            j["itemId"] = result["id"]
                        status = (
                            result.get("job_status")
                            if isinstance(result, dict) and result.get("job_status")
                            else "done"
                        )
                        detail = (
                            result.get("job_detail")
                            if isinstance(result, dict) and result.get("job_detail")
                            else "Completado"
                        )
                        self._finalize(j, status, detail, detail if status == "error" else None)
            except Exception as exc:  # noqa: BLE001
                with self._lock:
                    j = self._jobs.get(job_id)
                    if j:
                        self._finalize(j, "error", str(exc), str(exc))

        self._executor.submit(_runner)
        return snapshot

    def _finalize(self, job: dict[str, Any], status: str, detail: str, error: str | None) -> None:
        job["status"] = status
        job["stage"] = status
        job["detail"] = detail
        job["error"] = error
        job["current"] = job["total"]
        job["finishedAt"] = _now_iso()
        job["durationSec"] = _duration_seconds(job.get("startedAt"), job["finishedAt"])
        job["updatedAt"] = job["finishedAt"]
        job["_ts"] = time.time()
        self._remember(job)

    def _remember(self, job: dict[str, Any]) -> None:
        record = self._public(job)
        self._history = [r for r in self._history if r.get("id") != record.get("id")]
        self._history.append(record)
        self._history = self._history[-MAX_RUNS:]
        self._save_history()

    def _save_history(self) -> None:
        RUNS_FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp = RUNS_FILE.with_suffix(".tmp")
        try:
            tmp.write_text(
                json.dumps(self._history[-MAX_RUNS:], ensure_ascii=False, indent=2),
                encoding="utf-8",
            )
            tmp.replace(RUNS_FILE)
        except OSError:
            pass

    @staticmethod
    def _public(job: dict[str, Any]) -> dict[str, Any]:
        return {k: v for k, v in job.items() if not k.startswith("_")}

    def get_job(self, job_id: str) -> dict[str, Any] | None:
        with self._lock:
            job = self._jobs.get(job_id)
            return self._public(job) if job else None

    def list_jobs(self, limit: int = 20) -> list[dict[str, Any]]:
        with self._lock:
            items = sorted(self._jobs.values(), key=lambda x: x["_ts"], reverse=True)
            return [self._public(j) for j in items[:limit]]

    def list_runs(self, limit: int = 200) -> list[dict[str, Any]]:
        with self._lock:
            active = [
                self._public(j)
                for j in self._jobs.values()
                if j.get("status") in ("queued", "running")
            ]
            history = [dict(r) for r in self._history]
        seen = {j.get("id") for j in active}
        combined = active + [r for r in history if r.get("id") not in seen]
        combined.sort(key=lambda r: r.get("startedAt") or r.get("createdAt") or "", reverse=True)
        return combined[:limit]

    def clear_history(self) -> None:
        with self._lock:
            self._history = []
            self._save_history()


job_manager = JobManager()
