from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pathlib import Path
from sqlalchemy import update

from app.api.v1 import (
    asset_catalog,
    assets,
    engines,
    generation,
    module_changelog,
    modules,
    projects,
    real4dgs,
    settings,
    sources,
    studio,
    submissions,
)
from app.core.config import settings as cfg
from app.api.v1.engines import seed_engines
from app.api.v1.modules import seed_modules
from app.core.database import SessionLocal, init_db
from app.models.models import GenerationRun, PipelineTask


@asynccontextmanager
async def lifespan(app: FastAPI):  # noqa: ANN201
    await init_db()
    async with SessionLocal() as s:
        # 进程重启会丢失后台 asyncio 任务；将遗留 running 明确标记为中断
        await s.execute(
            update(PipelineTask)
            .where(PipelineTask.status == "running")
            .values(
                status="failed",
                progress=0.0,
                log="interrupted: server restarted during generation",
            )
        )
        await s.execute(
            update(GenerationRun)
            .where(GenerationRun.status.in_(("queued", "running")))
            .values(
                status="failed",
                progress=0.0,
                log="interrupted: server restarted during generation",
            )
        )
        await s.commit()
        await seed_engines(s)
        await seed_modules(s)  # 幂等回填模块技术台账（跨 agent 可追溯）
    yield


app = FastAPI(title="Web4D API", version="0.1", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

for r in (
    settings.router,
    projects.router,
    assets.router,
    sources.router,
    generation.router,
    studio.router,
    engines.router,
    modules.router,
    module_changelog.router,
    real4dgs.router,
    submissions.router,
    asset_catalog.router,
):
    app.include_router(r, prefix="/api/v1")

# 静态文件服务：生成素材与源视频分开存放，播放器/预览只读消费
_outputs_dir = Path(cfg.storage_root) / "outputs"
_uploads_dir = Path(cfg.storage_root) / "uploads"
_outputs_dir.mkdir(parents=True, exist_ok=True)
_uploads_dir.mkdir(parents=True, exist_ok=True)
app.mount("/outputs", StaticFiles(directory=str(_outputs_dir)), name="outputs")
app.mount("/uploads", StaticFiles(directory=str(_uploads_dir)), name="uploads")


@app.get("/health")
async def health() -> dict:
    return {"status": "ok", "service": "web4d"}
