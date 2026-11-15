from __future__ import annotations

import asyncio
import uuid
from datetime import datetime, timezone
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.studio import normalize_rig
from app.core.config import settings
from app.core.database import SessionLocal, get_db
from app.models.models import Asset, EngineAdapter, GenerationRun, PipelineTask, Project
from app.schemas.schemas import GenerationRequest, GenerationRunOut, TaskOut
from app.services.inference.adapter import get_backend

router = APIRouter(prefix="/generation", tags=["generation"])
_background_tasks: set[asyncio.Task] = set()


def _source_path(project_id: str, asset: Asset) -> Path:
    prefix = f"/uploads/{project_id}/"
    if not asset.manifest_path.startswith(prefix):
        raise HTTPException(400, "source asset is not a project upload")
    relative = asset.manifest_path[len(prefix):]
    upload_root = (Path(settings.storage_root) / "uploads" / project_id).resolve()
    path = (upload_root / relative).resolve()
    # 防止通用 Asset CRUD 写入 ../ 路径后把任意本机文件交给推理子进程
    if upload_root != path.parent and upload_root not in path.parents:
        raise HTTPException(400, "invalid source asset path")
    if not path.is_file():
        raise HTTPException(400, "source video file is missing on disk")
    return path


async def _execute_generation(
    *,
    task_id: str,
    run_record_id: str,
    project_id: str,
    project_name: str,
    backend_name: str,
    views: int,
    duration_sec: float,
    trajectory: str,
    radius: float,
    height: float,
    source_path: str | None,
    source_name: str | None,
    run_id: str,
) -> None:
    """后台执行真实推理；HTTP 请求只负责排队，不占用浏览器连接。"""
    async with SessionLocal() as db:
        task = (
            await db.execute(select(PipelineTask).where(PipelineTask.id == task_id))
        ).scalar_one_or_none()
        run_record = (
            await db.execute(
                select(GenerationRun).where(GenerationRun.id == run_record_id)
            )
        ).scalar_one_or_none()
        if task is None or run_record is None:
            return
        task.status = "running"
        task.progress = 0.05
        task.log = f"run={run_id}; starting {backend_name}"
        run_record.status = "running"
        run_record.progress = 0.05
        run_record.log = f"run={run_id}; starting {backend_name}"
        await db.commit()

        async def report_progress(value: float, message: str) -> None:
            bounded = max(0.0, min(0.99, value))
            task.progress = bounded
            task.log = f"run={run_id}; {message}"
            run_record.progress = bounded
            run_record.log = f"run={run_id}; {message}"
            await db.commit()

        try:
            backend = get_backend(backend_name)
            result = await backend.run(
                project_id,
                views,
                duration_sec,
                source_path=source_path,
                source_name=source_name,
                trajectory=trajectory,
                radius=radius,
                height=height,
                output_key=run_id,
                progress_cb=report_progress,
            )
            task.status = "done"
            task.progress = 1.0
            task.log = (
                f"{result.log}; run={run_id}; source={source_name or 'none'}"
            )
            asset = Asset(
                project_id=project_id,
                name=f"{project_name} · 4D · {run_id}",
                kind="video_matrix",
                manifest_path=f"/outputs/{project_id}/{run_id}/manifest.json",
                status="ready",
            )
            db.add(asset)
            await db.flush()
            run_record.status = "done"
            run_record.progress = 1.0
            run_record.log = task.log
            run_record.asset_id = asset.id
            await db.commit()
        except Exception as exc:  # noqa: BLE001 - 异步任务必须留下可诊断失败记录
            task.status = "failed"
            task.progress = 0.0
            task.log = f"run={run_id}; {type(exc).__name__}: {exc}"
            run_record.status = "failed"
            run_record.progress = 0.0
            run_record.log = task.log
            await db.commit()


@router.post("/run", response_model=TaskOut, status_code=202)
async def run_generation(
    req: GenerationRequest, db: AsyncSession = Depends(get_db)
) -> TaskOut:
    proj = (
        await db.execute(select(Project).where(Project.id == req.project_id))
    ).scalar_one_or_none()
    if not proj:
        raise HTTPException(404, "project not found")

    backend_name = req.backend or settings.default_inference_backend
    engine = (
        await db.execute(
            select(EngineAdapter).where(EngineAdapter.key == backend_name)
        )
    ).scalar_one_or_none()
    if engine is None:
        raise HTTPException(400, f"unknown engine: {backend_name}")
    if not engine.enabled:
        raise HTTPException(400, f"engine disabled: {backend_name}")

    try:
        get_backend(backend_name)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc

    rig = normalize_rig(proj.rig_config)
    views = req.views if req.views is not None else int(rig["camera_count"])
    duration_sec = (
        req.duration_sec if req.duration_sec is not None else float(rig["duration_sec"])
    )
    trajectory = req.trajectory or str(rig["trajectory"])
    if backend_name == "4danyone" and views % 6 != 0:
        raise HTTPException(400, "4DAnyone requires a view count divisible by 6")

    source_path: Path | None = None
    source_name: str | None = None
    if req.source_asset_id:
        source = (
            await db.execute(
                select(Asset).where(
                    Asset.id == req.source_asset_id,
                    Asset.project_id == req.project_id,
                    Asset.kind == "source_video",
                )
            )
        ).scalar_one_or_none()
        if source is None:
            raise HTTPException(400, "source asset not found in this project")
        source_path = _source_path(req.project_id, source)
        source_name = source.name
    elif backend_name != "mock":
        raise HTTPException(400, f"{backend_name} requires a source video")

    current = (
        await db.execute(
            select(PipelineTask).where(
                PipelineTask.project_id == req.project_id,
                PipelineTask.stage == "generate",
            )
        )
    ).scalar_one_or_none()
    if current is not None and current.status == "running":
        raise HTTPException(409, "a generation task is already running for this project")
    if current is None:
        current = PipelineTask(project_id=req.project_id, stage="generate")
        db.add(current)

    run_id = (
        datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        + "-"
        + uuid.uuid4().hex[:8]
    )
    current.backend = backend_name
    current.status = "running"
    current.progress = 0.01
    current.log = f"run={run_id}; queued ({backend_name})"
    run_record = GenerationRun(
        project_id=req.project_id,
        run_id=run_id,
        backend=backend_name,
        status="queued",
        progress=0.0,
        log=f"run={run_id}; queued ({backend_name})",
    )
    db.add(run_record)
    await db.commit()
    await db.refresh(current)
    await db.refresh(run_record)

    background = asyncio.create_task(
        _execute_generation(
            task_id=current.id,
            run_record_id=run_record.id,
            project_id=req.project_id,
            project_name=proj.name,
            backend_name=backend_name,
            views=views,
            duration_sec=duration_sec,
            trajectory=trajectory,
            radius=float(rig["radius"]),
            height=float(rig["height"]),
            source_path=str(source_path) if source_path else None,
            source_name=source_name,
            run_id=run_id,
        )
    )
    _background_tasks.add(background)
    background.add_done_callback(_background_tasks.discard)
    return TaskOut.model_validate(current)


@router.get("/tasks", response_model=list[TaskOut])
async def list_tasks(db: AsyncSession = Depends(get_db)) -> list[TaskOut]:
    rows = (
        await db.execute(select(PipelineTask).order_by(PipelineTask.created_at.desc()))
    ).scalars().all()
    return [TaskOut.model_validate(r) for r in rows]


@router.get("/runs", response_model=list[GenerationRunOut])
async def list_runs(
    project_id: str | None = None,
    limit: int = 20,
    db: AsyncSession = Depends(get_db),
) -> list[GenerationRunOut]:
    limit = min(max(limit, 1), 100)
    stmt = select(GenerationRun).order_by(GenerationRun.created_at.desc()).limit(limit)
    if project_id:
        stmt = stmt.where(GenerationRun.project_id == project_id)
    rows = (await db.execute(stmt)).scalars().all()
    return [GenerationRunOut.model_validate(r) for r in rows]
