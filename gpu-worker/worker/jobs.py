from __future__ import annotations

import asyncio
import traceback
import uuid
from dataclasses import dataclass, field
from pathlib import Path

from worker.config import settings
from worker.packaging import zip_artifact
from worker.runners import run_job
from worker.schemas import JobConfig, JobOut, now_iso


@dataclass
class JobRecord:
    id: str
    source_path: Path
    config: JobConfig
    status: str = "queued"
    progress: float = 0.0
    message: str = "queued"
    created_at: str = field(default_factory=now_iso)
    updated_at: str = field(default_factory=now_iso)
    artifact_path: Path | None = None
    error: str | None = None
    task: asyncio.Task | None = None

    def to_out(self) -> JobOut:
        return JobOut(
            id=self.id,
            status=self.status,
            progress=self.progress,
            message=self.message,
            created_at=self.created_at,
            updated_at=self.updated_at,
            artifact_url=(
                f"/v1/jobs/{self.id}/artifact"
                if self.status == "succeeded"
                else None
            ),
            error=self.error,
        )


class JobManager:
    def __init__(self) -> None:
        self.root = Path(settings.jobs_root)
        self.root.mkdir(parents=True, exist_ok=True)
        self._jobs: dict[str, JobRecord] = {}
        self._gpu_slot = asyncio.Semaphore(1)

    def create(
        self, source_path: Path, config: JobConfig, job_id: str | None = None
    ) -> JobRecord:
        job_id = job_id or uuid.uuid4().hex
        record = JobRecord(id=job_id, source_path=source_path, config=config)
        self._jobs[job_id] = record
        return record

    def get(self, job_id: str) -> JobRecord | None:
        return self._jobs.get(job_id)

    def start(self, job_id: str) -> None:
        record = self._jobs[job_id]
        record.task = asyncio.create_task(self._execute(record))

    async def cancel(self, job_id: str) -> JobRecord | None:
        record = self._jobs.get(job_id)
        if record is None:
            return None
        if record.task and not record.task.done():
            record.task.cancel()
            try:
                await record.task
            except asyncio.CancelledError:
                pass
        if record.status in {"queued", "running"}:
            self._set(record, status="cancelled", message="cancelled")
        return record

    async def _execute(self, record: JobRecord) -> None:
        async with self._gpu_slot:
            if record.status == "cancelled":
                return
            self._set(record, status="running", progress=0.02, message="waiting for GPU")

            async def progress(value: float, message: str) -> None:
                self._set(record, progress=max(0.0, min(1.0, value)), message=message)

            job_dir = self.root / record.id
            try:
                artifact_dir = await run_job(
                    job_dir, record.source_path, record.config, progress
                )
                artifact_zip = job_dir / "artifact.zip"
                await asyncio.to_thread(zip_artifact, artifact_dir, artifact_zip)
                record.artifact_path = artifact_zip
                self._set(record, status="succeeded", progress=1.0, message="artifact ready")
            except asyncio.CancelledError:
                self._set(record, status="cancelled", message="cancelled")
                raise
            except Exception as exc:  # noqa: BLE001 - 失败消息必须返回给控制面
                log_path = job_dir / "error.log"
                log_path.write_text(traceback.format_exc(), encoding="utf-8")
                self._set(
                    record,
                    status="failed",
                    message="job failed",
                    error=f"{type(exc).__name__}: {exc}",
                )

    @staticmethod
    def _set(
        record: JobRecord,
        *,
        status: str | None = None,
        progress: float | None = None,
        message: str | None = None,
        error: str | None = None,
    ) -> None:
        if status is not None:
            record.status = status
        if progress is not None:
            record.progress = progress
        if message is not None:
            record.message = message
        if error is not None:
            record.error = error
        record.updated_at = now_iso()


manager = JobManager()


def new_job_dir(job_id: str) -> Path:
    path = Path(settings.jobs_root) / job_id
    path.mkdir(parents=True, exist_ok=True)
    return path
