from datetime import datetime
from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field


class ProjectCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    description: str = ""
    rig_config: dict = {}


class ProjectUpdate(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None
    rig_config: Optional[dict] = None


class ProjectOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    name: str
    description: str
    rig_config: dict
    created_at: datetime


class AssetCreate(BaseModel):
    project_id: str
    name: str
    kind: str = "video_matrix"
    manifest_path: str = ""


class AssetUpdate(BaseModel):
    name: Optional[str] = None
    kind: Optional[str] = None
    manifest_path: Optional[str] = None
    status: Optional[str] = None


class AssetOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    project_id: str
    name: str
    kind: str
    manifest_path: str
    status: str
    created_at: datetime


class TaskOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    project_id: str
    stage: str
    backend: str
    status: str
    progress: float
    log: str
    created_at: datetime


class GenerationRunOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    project_id: str
    run_id: str
    backend: str
    status: str
    progress: float
    log: str
    asset_id: Optional[str] = None
    created_at: datetime
    updated_at: datetime


class GenerationRequest(BaseModel):
    project_id: str
    source_asset_id: Optional[str] = None
    # 未显式传入时，从项目 rig_config 读取，保证「采集棚配置 → 生成」不是两套参数
    views: Optional[int] = Field(default=None, ge=1, le=48)
    duration_sec: Optional[float] = Field(default=None, gt=0, le=60)
    backend: Optional[str] = None  # 未传时使用 Settings.default_inference_backend
    trajectory: Optional[Literal["orbit", "spiral", "dolly"]] = None


class SettingsOut(BaseModel):
    default_inference_backend: str
    mock_enabled: bool
    cloudgpu_base_url: str


class SettingsUpdate(BaseModel):
    default_inference_backend: Optional[str] = None
    mock_enabled: Optional[bool] = None
    cloudgpu_base_url: Optional[str] = None


class RigConfig(BaseModel):
    camera_count: int = Field(default=24, ge=3, le=48)
    radius: float = Field(default=2.0, ge=0.5, le=20.0)
    height: float = Field(default=1.2, ge=0.0, le=5.0)
    trajectory: Literal["orbit", "spiral", "dolly"] = "orbit"
    duration_sec: float = Field(default=10.0, gt=0, le=60.0)


class ListOut(BaseModel):
    items: list[Any]
    total: int
    page: int
    page_size: int


# ── 动态引擎注册表（Web4D 的「引擎动态控制」标准化载体）──────────────
# 类比 web3D 的引擎绑定，但以可配置实体呈现：启停 / 显存档 / 参数皆可运行时改，前端零改。
class EngineAdapterCreate(BaseModel):
    key: str = Field(..., min_length=1, max_length=40)
    name: str
    kind: str = "inference"  # inference | render
    enabled: bool = True
    gpu_tier: str = "cpu"  # cpu | 24gb | 46gb
    params: dict = {}


class EngineAdapterUpdate(BaseModel):
    name: Optional[str] = None
    kind: Optional[str] = None
    enabled: Optional[bool] = None
    gpu_tier: Optional[str] = None
    params: Optional[dict] = None


class EngineAdapterOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    key: str
    name: str
    kind: str
    enabled: bool
    gpu_tier: str
    params: dict
    created_at: datetime


# ── 模块技术台账（ModuleRegistry：跨 agent 可追溯的功能/技术/版本痕迹）──────
class ModuleCreate(BaseModel):
    key: str = Field(..., min_length=1, max_length=60)
    name: str
    stage: str = "planning"  # planning | in_dev | landed
    description: str = ""
    open_source_tech: dict = {}
    optimization_notes: str = ""


class ModuleUpdate(BaseModel):
    name: Optional[str] = None
    stage: Optional[str] = None
    description: Optional[str] = None
    open_source_tech: Optional[dict] = None
    optimization_notes: Optional[str] = None


class ModuleOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    key: str
    name: str
    stage: str
    description: str
    open_source_tech: dict
    optimization_notes: str
    created_at: datetime
    updated_at: datetime


class ModuleChangelogCreate(BaseModel):
    module_id: str
    version: str
    summary: str = ""
    tech_notes: str = ""


class ModuleChangelogUpdate(BaseModel):
    version: Optional[str] = None
    summary: Optional[str] = None
    tech_notes: Optional[str] = None


class ModuleChangelogOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    module_id: str
    version: str
    summary: str
    tech_notes: str
    created_at: datetime
