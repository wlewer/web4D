"""源视频摄取：把单目视频落到项目素材目录，并登记为可追溯的 source_video 资产。

设计约束：
- 上传文件名不参与磁盘路径，避免路径穿越与覆盖；磁盘名使用随机 UUID。
- 仅接受常见视频容器，并校验 MP4/MOV 的 ftyp 或 WebM/MKV 的 EBML 文件头。
- 产物存放在 storage/uploads/<project_id>/，经 /uploads 只读静态路由提供。
"""
from __future__ import annotations

import uuid
from pathlib import Path

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_db
from app.models.models import Asset, Project
from app.schemas.schemas import AssetOut

router = APIRouter(tags=["sources"])

_ALLOWED_SUFFIXES = {".mp4", ".mov", ".webm", ".mkv"}


def _looks_like_video(head: bytes) -> bool:
    # ISO BMFF: MP4 / MOV 的 box type 位于第 4–8 字节
    if len(head) >= 8 and head[4:8] == b"ftyp":
        return True
    # Matroska / WebM 的 EBML 头
    return head.startswith(b"\x1a\x45\xdf\xa3")


@router.post("/projects/{project_id}/source", response_model=AssetOut, status_code=201)
async def upload_source_video(
    project_id: str,
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
) -> AssetOut:
    project = (
        await db.execute(select(Project).where(Project.id == project_id))
    ).scalar_one_or_none()
    if project is None:
        raise HTTPException(404, "project not found")

    original_name = Path(file.filename or "source").name
    suffix = Path(original_name).suffix.lower()
    if suffix not in _ALLOWED_SUFFIXES:
        raise HTTPException(415, "unsupported video type; use mp4/mov/webm/mkv")

    head = await file.read(16)
    if not _looks_like_video(head):
        raise HTTPException(415, "file content is not a recognized video container")
    await file.seek(0)

    stored_name = f"{uuid.uuid4().hex}{suffix}"
    upload_dir = Path(settings.storage_root) / "uploads" / project_id
    upload_dir.mkdir(parents=True, exist_ok=True)
    dest = upload_dir / stored_name
    limit = max(1, settings.max_upload_mb) * 1024 * 1024
    written = 0

    try:
        with dest.open("wb") as out:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                written += len(chunk)
                if written > limit:
                    raise HTTPException(
                        413, f"source video exceeds {settings.max_upload_mb} MB limit"
                    )
                out.write(chunk)
        if written == 0:
            raise HTTPException(400, "empty upload")
    except Exception:
        dest.unlink(missing_ok=True)
        raise
    finally:
        await file.close()

    asset = Asset(
        project_id=project_id,
        name=original_name[:120],
        kind="source_video",
        manifest_path=f"/uploads/{project_id}/{stored_name}",
        status="ready",
    )
    db.add(asset)
    await db.commit()
    await db.refresh(asset)
    return AssetOut.model_validate(asset)
