"""项目管理：删除项目时级联清理资产、任务、运行历史与磁盘产物。"""
from __future__ import annotations

import shutil
from pathlib import Path

from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.crud import BaseService
from app.core.router import crud_router
from app.models.models import Asset, GenerationRun, PipelineTask, Project
from app.schemas.schemas import ProjectCreate, ProjectOut, ProjectUpdate


class ProjectService(BaseService):
    async def delete(self, db: AsyncSession, obj_id: str) -> bool:
        project = await self.get(db, obj_id)
        if project is None:
            return False
        await db.execute(delete(Asset).where(Asset.project_id == obj_id))
        await db.execute(delete(PipelineTask).where(PipelineTask.project_id == obj_id))
        await db.execute(delete(GenerationRun).where(GenerationRun.project_id == obj_id))
        await db.delete(project)
        await db.commit()

        # DB 事务提交后再清理磁盘，避免半删状态；文件不存在不影响删除成功
        for path in (
            Path(settings.storage_root) / "uploads" / obj_id,
            Path(settings.storage_root) / "outputs" / obj_id,
        ):
            shutil.rmtree(path, ignore_errors=True)
        return True


service = ProjectService(Project, ProjectOut)
router = crud_router(
    "/projects",
    ["projects"],
    service,
    ProjectCreate,
    ProjectUpdate,
    ProjectOut,
    order_by=Project.created_at.desc(),
)
