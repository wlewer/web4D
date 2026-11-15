from __future__ import annotations

from datetime import datetime, timezone
from typing import Literal

from pydantic import BaseModel, Field


class JobConfig(BaseModel):
    project_id: str
    run_id: str
    source_name: str = "source.mp4"
    engine: Literal["4danyone"] = "4danyone"
    views: int = Field(default=6, ge=1, le=48)
    views_per_layer: int | None = Field(default=None, ge=1, le=48)
    layer_pitches: str | None = None
    start_yaw: float = 0.0
    yaw_span: float = 360.0
    duration_sec: float = Field(default=10.0, gt=0, le=60)
    fps: int = Field(default=24, ge=1, le=60)
    trajectory: str = "orbit"
    radius: float = 2.0
    height: float = 1.2
    seed: int = 0


class JobView(BaseModel):
    id: str
    video: str
    azimuth: float
    pose: dict | None = None


class JobOut(BaseModel):
    id: str
    status: Literal["queued", "running", "succeeded", "failed", "cancelled"]
    progress: float
    message: str
    created_at: str
    updated_at: str
    artifact_url: str | None = None
    error: str | None = None


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()
