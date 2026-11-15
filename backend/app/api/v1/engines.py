"""动态引擎注册表（Web4D 的「引擎动态控制」标准化载体）。

- 通用 CRUD 基座提供 engines 的列表/详情/创建/更新/删除；
- `seed_engines` 在启动时把内置引擎（mock / freeorbit4d / cloudgpu）写入，前端可在 Studio 中动态选择；
- 新增推理后端 = 注册一条 EngineAdapter 记录，播放器/采集棚无需改动。
"""
from fastapi import APIRouter
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.crud import BaseService
from app.core.router import crud_router
from app.models.models import EngineAdapter
from app.schemas.schemas import (
    EngineAdapterCreate,
    EngineAdapterOut,
    EngineAdapterUpdate,
)

service = BaseService(EngineAdapter, EngineAdapterOut)
router = crud_router(
    "/engines", ["engines"], service, EngineAdapterCreate, EngineAdapterUpdate, EngineAdapterOut
)


# 内置引擎：随项目启动种子化（FreeOrbit4D 为本期首选真实生成器，详见 docs/技术方案-v1.0.md §2.6）
DEFAULT_ENGINES = [
    {"key": "mock", "name": "Mock 合成（测试占位）", "kind": "inference", "enabled": True, "gpu_tier": "cpu"},
    {
        "key": "cpu-preview",
        "name": "CPU 2.5D 预览（本地视差）",
        "kind": "inference",
        "enabled": True,
        "gpu_tier": "cpu",
        "params": {"method": "opencv-2.5d-parallax", "real_model": False},
    },
    {
        "key": "4danyone",
        "name": "4DAnyone（真实多视角人物）",
        "kind": "inference",
        "enabled": bool(settings.gpu_worker_url),
        "gpu_tier": "24gb",
        "params": {"runner": "gpu-worker", "model": "4danyone-turbo"},
    },
    {"key": "freeorbit4d", "name": "FreeOrbit4D（CloudGPU 重拍）", "kind": "inference", "enabled": True, "gpu_tier": "46gb"},
    {"key": "cloudgpu", "name": "CloudGPU 通用推理", "kind": "inference", "enabled": False, "gpu_tier": "24gb"},
]


async def seed_engines(db: AsyncSession) -> None:
    """按 key 幂等补种，新增真实引擎不会因旧库已有记录而被跳过。"""
    for e in DEFAULT_ENGINES:
        existing = (
            await db.execute(select(EngineAdapter).where(EngineAdapter.key == e["key"]))
        ).scalar_one_or_none()
        if existing is None:
            db.add(EngineAdapter(**e))
        elif e["key"] == "4danyone" and settings.gpu_worker_url:
            # Worker 地址存在时自动开放真实引擎；未配置时保留数据库中的手动状态
            existing.enabled = True
    await db.commit()
