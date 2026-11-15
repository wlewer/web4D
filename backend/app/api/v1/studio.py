"""虚拟采集棚（Studio）：管理"软件定义相机阵"的环轨参数。"""
from fastapi import APIRouter, Depends, HTTPException
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.models.models import Project
from app.schemas.schemas import RigConfig

router = APIRouter(prefix="/studio", tags=["studio"])

DEFAULT_RIG = {
    "camera_count": 24,
    "radius": 2.0,
    "height": 1.2,
    "trajectory": "orbit",
    "duration_sec": 10.0,
}


def normalize_rig(raw: dict | None) -> dict:
    """兼容旧项目缺少字段/旧轨迹枚举的 rig_config，并始终返回完整合法配置。"""
    merged = {**DEFAULT_RIG, **(raw or {})}
    if merged.get("trajectory") not in {"orbit", "spiral", "dolly"}:
        merged["trajectory"] = "orbit"
    try:
        return RigConfig(**merged).model_dump()
    except ValidationError:
        # 历史脏数据不应阻塞采集棚打开；回退默认值，保存时再由用户确认
        return dict(DEFAULT_RIG)


@router.get("/rig")
async def get_default_rig() -> dict:
    return DEFAULT_RIG


@router.get("/projects/{pid}/rig")
async def get_project_rig(pid: str, db: AsyncSession = Depends(get_db)) -> dict:
    proj = (await db.execute(select(Project).where(Project.id == pid))).scalar_one_or_none()
    if not proj:
        raise HTTPException(404, "project not found")
    return normalize_rig(proj.rig_config)


@router.put("/projects/{pid}/rig")
async def update_rig(
    pid: str, rig: RigConfig, db: AsyncSession = Depends(get_db)
) -> dict:
    proj = (await db.execute(select(Project).where(Project.id == pid))).scalar_one_or_none()
    if not proj:
        raise HTTPException(404, "project not found")
    proj.rig_config = rig.model_dump()
    await db.commit()
    return {"ok": True, "rig": proj.rig_config}
