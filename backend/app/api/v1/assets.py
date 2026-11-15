"""4D 资产管理：通用 CRUD 基座；支持按 project_id 等值过滤。"""
from app.core.crud import BaseService
from app.core.router import crud_router
from app.models.models import Asset
from app.schemas.schemas import AssetCreate, AssetOut, AssetUpdate

service = BaseService(Asset, AssetOut)
router = crud_router(
    "/assets",
    ["assets"],
    service,
    AssetCreate,
    AssetUpdate,
    AssetOut,
    filter_fields=["project_id"],
    order_by=Asset.created_at.desc(),
)
