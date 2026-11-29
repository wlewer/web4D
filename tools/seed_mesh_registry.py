"""把新增的「网格资产库 / 引擎选型」模块幂等回填进当前后台 db。

为什么要单独一个脚本：seed_modules() 只在后端进程启动时执行，而本轮要求
「不启停任何服务」。此脚本用项目 .venv 直连 backend/web4d.db，复用同一份
SEED_MODULES 与同一个 seed_modules() 幂等逻辑，因此冷启动与热回填结果完全一致。

用法：.venv/Scripts/python.exe tools/seed_mesh_registry.py
"""
from __future__ import annotations

import asyncio
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BACKEND = ROOT / "backend"
sys.path.insert(0, str(BACKEND))

from sqlalchemy import func, select  # noqa: E402
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine  # noqa: E402

from app.api.v1.modules import SEED_MODULES, seed_modules  # noqa: E402
from app.models.models import Module, ModuleChangelog  # noqa: E402

DB = BACKEND / "web4d.db"
URL = f"sqlite+aiosqlite:///{DB.as_posix()}"
EXPECTED_KEYS = {"mesh-asset-library", "engine-stack-standard"}


async def main() -> int:
    engine = create_async_engine(URL)
    session_factory = async_sessionmaker(engine, expire_on_commit=False)
    try:
        async with session_factory() as db:
            before_m = (await db.execute(select(func.count()).select_from(Module))).scalar_one()
            before_c = (await db.execute(select(func.count()).select_from(ModuleChangelog))).scalar_one()
            await seed_modules(db)

        async with session_factory() as db:
            after_m = (await db.execute(select(func.count()).select_from(Module))).scalar_one()
            after_c = (await db.execute(select(func.count()).select_from(ModuleChangelog))).scalar_one()
            keys = set((await db.execute(select(Module.key))).scalars().all())
            new_logs = (await db.execute(
                select(func.count()).select_from(ModuleChangelog)
                .where(ModuleChangelog.version == "v0.9.22")
            )).scalar_one()
    finally:
        await engine.dispose()

    missing = EXPECTED_KEYS - keys
    print(f"[registry] modules {before_m} -> {after_m}, changelog {before_c} -> {after_c}")
    print(f"[registry] SEED_MODULES={len(SEED_MODULES)}, v0.9.22 logs={new_logs}, missing={sorted(missing)}")
    ok = not missing and after_m >= before_m and new_logs >= 2
    print("[registry] " + ("OK 幂等回填完成（未重启后端）" if ok else "FAIL 请检查"))
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
