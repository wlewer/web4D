import uuid
from datetime import datetime, timezone

from sqlalchemy import (
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    JSON,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _uid() -> str:
    return str(uuid.uuid4())


class Base(DeclarativeBase):
    pass


class Project(Base):
    """4D 制作项目（一个虚拟采集棚工程）。"""

    __tablename__ = "projects"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uid)
    name: Mapped[str] = mapped_column(String(120))
    description: Mapped[str] = mapped_column(Text, default="")
    rig_config: Mapped[dict] = mapped_column(JSON, default=dict)  # 虚拟采集棚相机阵参数
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_now)


class Asset(Base):
    """产出的 4D 资产（视频矩阵 / 4D 高斯 / 抽帧序列），可回前端播放器。"""

    __tablename__ = "assets"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uid)
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id"))
    name: Mapped[str] = mapped_column(String(120))
    kind: Mapped[str] = mapped_column(String(40), default="video_matrix")  # video_matrix|gaussian|frames
    manifest_path: Mapped[str] = mapped_column(String(512), default="")
    status: Mapped[str] = mapped_column(String(20), default="ready")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_now)


class PipelineTask(Base):
    """管线当前状态（兼容旧看板）；每次生成的不可变事实记录见 GenerationRun。"""

    __tablename__ = "tasks"
    __table_args__ = (UniqueConstraint("project_id", "stage", name="uq_proj_stage"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uid)
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id"))
    stage: Mapped[str] = mapped_column(String(40))  # ingest|generate|package
    backend: Mapped[str] = mapped_column(String(20), default="mock")  # mock|cloudgpu
    status: Mapped[str] = mapped_column(String(20), default="pending")  # pending|running|done|failed
    progress: Mapped[float] = mapped_column(Float, default=0.0)
    log: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_now)


class GenerationRun(Base):
    """一次生成的不可变历史记录：run_id、状态、进度、日志与最终资产。"""

    __tablename__ = "generation_runs"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uid)
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id"))
    run_id: Mapped[str] = mapped_column(String(80), unique=True)
    backend: Mapped[str] = mapped_column(String(20), default="mock")
    status: Mapped[str] = mapped_column(String(20), default="queued")
    progress: Mapped[float] = mapped_column(Float, default=0.0)
    log: Mapped[str] = mapped_column(Text, default="")
    asset_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=_now, onupdate=_now)


class EngineAdapter(Base):
    """动态引擎注册表：推理/渲染后端可插拔、可启停、可配置（等价于「引擎动态控制」）。"""

    __tablename__ = "engine_adapters"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uid)
    key: Mapped[str] = mapped_column(String(40), unique=True)  # mock | freeorbit4d | cloudgpu
    name: Mapped[str] = mapped_column(String(120))
    kind: Mapped[str] = mapped_column(String(40), default="inference")  # inference | render
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    gpu_tier: Mapped[str] = mapped_column(String(20), default="cpu")  # cpu | 24gb | 46gb
    params: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_now)


class Module(Base):
    """模块技术台账：记录 web4D 各功能模块的阶段 / 开源技术 / 可优化点（跨 agent 可读）。"""

    __tablename__ = "modules"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uid)
    key: Mapped[str] = mapped_column(String(60), unique=True)  # 稳定标识，如 player-view-interp
    name: Mapped[str] = mapped_column(String(120))
    stage: Mapped[str] = mapped_column(String(20), default="planning")  # planning | in_dev | landed
    description: Mapped[str] = mapped_column(Text, default="")
    open_source_tech: Mapped[dict] = mapped_column(JSON, default=dict)  # {libs:[...], note:""}
    optimization_notes: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=_now, onupdate=_now)


class ModuleChangelog(Base):
    """模块版本修复痕迹：每个模块的逐版本变更（版本 / 摘要 / 技术变更）。"""

    __tablename__ = "module_changelog"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uid)
    module_id: Mapped[str] = mapped_column(ForeignKey("modules.id"))
    version: Mapped[str] = mapped_column(String(40))
    summary: Mapped[str] = mapped_column(Text, default="")
    tech_notes: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_now)
