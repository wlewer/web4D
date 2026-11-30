from __future__ import annotations

import sys
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

_ROOT = Path(__file__).resolve().parent.parent


class WorkerSettings(BaseSettings):
    """GPU Worker 配置。

    生产：设 WEB4D_WORKER_DRY_RUN=0，配置 4DAnyone 仓库路径；
    本地：保持 dry_run=1，用前端 demo 视频验证控制面与视频矩阵播放。
    """

    model_config = SettingsConfigDict(env_prefix="WEB4D_WORKER_", extra="ignore")

    jobs_root: str = str(_ROOT.parent / "runtime" / "gpu-jobs")
    auth_token: str = ""
    # 默认必须先显式开启 dry-run，避免生产误把模拟视频当真实 4DAnyone 输出
    dry_run: bool = False
    demo_video_dir: str = str(_ROOT.parent / "frontend" / "public" / "demo")
    four_d_anyone_root: str = ""
    python_bin: str = sys.executable
    max_upload_mb: int = 500
    job_timeout_sec: int = 7200
    max_output_views: int = 48


settings = WorkerSettings()
