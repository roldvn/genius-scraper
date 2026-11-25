import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from typing import Any, Callable


def _now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


class JobManager:
    """Gestor ligero de trabajos en segundo plano para scraping y sincronización."""

    def __init__(self, max_workers: int = 2) -> None:
        self._executor = ThreadPoolExecutor(max_workers=max_workers, thread_name_prefix="genius-job")
        self._lock = threading.Lock()
        self._jobs: dict[str, dict[str, Any]] = {}

    def submit(
        self,
        kind: str,
        label: str,
        fn: Callable[[Callable[[str, str, int, int], None]], Any],
        item_id: str | None = None,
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
            "error": None,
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
                        j["status"] = "done"
                        j["stage"] = "done"
                        j["detail"] = "Completado"
                        j["current"] = j["total"]
                        if isinstance(result, dict) and result.get("id"):
                            j["itemId"] = result["id"]
                        j["updatedAt"] = _now_iso()
                        j["_ts"] = time.time()
            except Exception as exc:  # noqa: BLE001
                with self._lock:
                    j = self._jobs.get(job_id)
                    if j:
                        j["status"] = "error"
                        j["stage"] = "error"
                        j["detail"] = str(exc)
                        j["error"] = str(exc)
                        j["updatedAt"] = _now_iso()
                        j["_ts"] = time.time()

        self._executor.submit(_runner)
        return snapshot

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


job_manager = JobManager()
