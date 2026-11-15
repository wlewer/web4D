from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

_PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="WEB4D_", env_file=".env", extra="ignore"
    )

    project_name: str = "Web4D"
    debug: bool = True
    database_url: str = f"sqlite+aiosqlite:///{_PROJECT_ROOT / 'web4d.db'}"
    api_v1_prefix: str = "/api/v1"

    # 推理适配层：编排优先，本轮默认 mock 占位，GPU 环境后置
    default_inference_backend: str = "mock"  # mock | freeorbit4d | cloudgpu
    mock_enabled: bool = True
    cloudgpu_base_url: str = ""

    # FreeOrbit4D 适配层：真实推理在 CloudGPU(≥46GB) 容器内经 FreeOrbit4D 二进制执行；
    # freeorbit4d_bin 为空 → 本地 CPU re-shot 占位（仅验证编排/契约，不冒充模型推理）
    freeorbit4d_bin: str = ""
    freeorbit4d_sample: str = ""  # 真实推理的输入单目视频路径（由 rig_config / 部署注入）

    storage_root: str = str(_PROJECT_ROOT / "storage")
    max_upload_mb: int = 200
    # CPU 深度分层：模型缺失时 CPUPreviewAdapter 自动回退运动 mask
    depth_model_path: str = str(_PROJECT_ROOT / "models" / "depth" / "depth-anything-v2-small-quantized.onnx")
    enable_cpu_depth: bool = True

    # 真实 GPU 推理 Worker（4DAnyone / FreeOrbit4D）。为空时真实引擎不可执行。
    gpu_worker_url: str = ""
    gpu_worker_token: str = ""
    gpu_worker_timeout_sec: int = 7200
    gpu_worker_poll_sec: float = 2.0
    # 仅本地控制面测试允许接收 Worker dry-run 产物；生产必须为 False
    allow_dry_run_worker: bool = False


settings = Settings()
