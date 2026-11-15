"""模块版本修复痕迹（ModuleChangelog）：经 /api/v1/module-changelog?module_id=... 等值过滤查询。

与 modules 同属 ModuleRegistry 台账；每个模块的逐版本变更（版本 / 摘要 / 技术变更）都落在这里，
保证「每个修复版本提升都有痕迹记录」。
"""
from app.core.crud import BaseService
from app.core.router import crud_router
from app.models.models import ModuleChangelog
from app.schemas.schemas import (
    ModuleChangelogCreate,
    ModuleChangelogOut,
    ModuleChangelogUpdate,
)

service = BaseService(ModuleChangelog, ModuleChangelogOut)
router = crud_router(
    "/module-changelog",
    ["moduleChangelog"],
    service,
    ModuleChangelogCreate,
    ModuleChangelogUpdate,
    ModuleChangelogOut,
    filter_fields=["module_id"],
    order_by=ModuleChangelog.created_at.desc(),
)
