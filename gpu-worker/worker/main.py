from __future__ import annotations

import asyncio
import secrets
import shutil
import uuid
from pathlib import Path

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.responses import FileResponse

from worker.config import settings
from worker.jobs import manager
from worker.runners import validate_4danyone_source
from worker.schemas import JobConfig, JobOut

app = FastAPI(title="Web4D GPU Worker", version="0.1")

_ALLOWED_SUFFIXES = {".mp4", ".mov", ".webm", ".mkv"}


@app.on_event("startup")
async def validate_worker_config() -> None:
    # 真实模式下禁止无鉴权、无模型目录启动
    if settings.dry_run:
        return
    if not settings.auth_token:
        raise RuntimeError("WEB4D_WORKER_AUTH_TOKEN is required when dry_run is disabled")
    if not settings.four_d_anyone_root:
        raise RuntimeError(
            "WEB4D_WORKER_FOUR_D_ANYONE_ROOT is required when dry_run is disabled"
        )


async def require_token(authorization: str | None = Header(default=None)) -> None:
    if not settings.auth_token:
        return
    if not authorization or not secrets.compare_digest(
        authorization, f"Bearer {settings.auth_token}"
    ):
        raise HTTPException(401, "invalid worker token")


def _looks_like_video(head: bytes) -> bool:
    if len(head) >= 8 and head[4:8] == b"ftyp":
        return True
    return head.startswith(b"\x1a\x45\xdf\xa3")


@app.get("/health")
async def health() -> dict:
    root = Path(settings.four_d_anyone_root) if settings.four_d_anyone_root else None
    return {
        "status": "ok",
        "service": "web4d-gpu-worker",
        "dry_run": settings.dry_run,
        "four_d_anyone_ready": bool(root and (root / "inference.py").is_file()),
        "max_views": settings.max_output_views,
    }


@app.post("/v1/jobs", response_model=JobOut, status_code=202, dependencies=[Depends(require_token)])
async def submit_job(
    file: UploadFile = File(...),
    config: str = Form(...),
) -> JobOut:
    try:
        job_config = JobConfig.model_validate_json(config)
    except Exception as exc:
        raise HTTPException(422, f"invalid job config: {exc}") from exc
    if job_config.views > settings.max_output_views:
        raise HTTPException(422, f"views exceeds worker limit {settings.max_output_views}")
    if job_config.engine == "4danyone" and job_config.views % 6 != 0:
        raise HTTPException(422, "4DAnyone total views must be divisible by 6")

    name = Path(file.filename or "source.mp4").name
    suffix = Path(name).suffix.lower()
    if suffix not in _ALLOWED_SUFFIXES:
        raise HTTPException(415, "unsupported source video type")
    head = await file.read(16)
    if not _looks_like_video(head):
        raise HTTPException(415, "source is not a recognized video container")
    await file.seek(0)

    job_id = uuid.uuid4().hex
    job_dir = Path(settings.jobs_root) / job_id
    job_dir.mkdir(parents=True, exist_ok=False)
    source_path = job_dir / f"source{suffix}"
    limit = max(1, settings.max_upload_mb) * 1024 * 1024
    written = 0
    try:
        with source_path.open("wb") as out:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                written += len(chunk)
                if written > limit:
                    raise HTTPException(413, f"source exceeds {settings.max_upload_mb} MB")
                out.write(chunk)
        if written == 0:
            raise HTTPException(400, "empty source upload")
    except Exception:
        source_path.unlink(missing_ok=True)
        raise
    finally:
        await file.close()

    if not settings.dry_run:
        try:
            await asyncio.to_thread(validate_4danyone_source, source_path)
        except Exception as exc:
            shutil.rmtree(job_dir, ignore_errors=True)
            raise HTTPException(422, f"invalid 4DAnyone source: {exc}") from exc

    job_config = job_config.model_copy(update={"source_name": name})
    record = manager.create(source_path, job_config, job_id=job_id)
    manager.start(record.id)
    return record.to_out()


@app.get("/v1/jobs/{job_id}", response_model=JobOut, dependencies=[Depends(require_token)])
async def get_job(job_id: str) -> JobOut:
    record = manager.get(job_id)
    if record is None:
        raise HTTPException(404, "job not found")
    return record.to_out()


@app.post(
    "/v1/jobs/{job_id}/cancel",
    response_model=JobOut,
    dependencies=[Depends(require_token)],
)
async def cancel_job(job_id: str) -> JobOut:
    record = await manager.cancel(job_id)
    if record is None:
        raise HTTPException(404, "job not found")
    return record.to_out()


@app.get("/v1/jobs/{job_id}/artifact", dependencies=[Depends(require_token)])
async def get_artifact(job_id: str) -> FileResponse:
    record = manager.get(job_id)
    if record is None:
        raise HTTPException(404, "job not found")
    if record.status != "succeeded" or record.artifact_path is None:
        raise HTTPException(409, f"artifact not ready: {record.status}")
    return FileResponse(
        record.artifact_path,
        media_type="application/zip",
        filename=f"web4d-{job_id}.zip",
    )
