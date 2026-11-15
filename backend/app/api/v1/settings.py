from fastapi import APIRouter

from app.core.config import settings
from app.schemas.schemas import SettingsOut, SettingsUpdate

router = APIRouter(prefix="/settings", tags=["settings"])


@router.get("", response_model=SettingsOut)
async def get_settings() -> SettingsOut:
    return SettingsOut(
        default_inference_backend=settings.default_inference_backend,
        mock_enabled=settings.mock_enabled,
        cloudgpu_base_url=settings.cloudgpu_base_url,
    )


@router.put("", response_model=SettingsOut)
async def update_settings(payload: SettingsUpdate) -> SettingsOut:
    if payload.default_inference_backend is not None:
        settings.default_inference_backend = payload.default_inference_backend
    if payload.mock_enabled is not None:
        settings.mock_enabled = payload.mock_enabled
    if payload.cloudgpu_base_url is not None:
        settings.cloudgpu_base_url = payload.cloudgpu_base_url
    return await get_settings()
