from __future__ import annotations

import json
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterable

from worker.schemas import JobConfig, JobView


def write_video_manifest(
    work_dir: Path,
    config: JobConfig,
    views: Iterable[JobView],
    *,
    engine_meta: dict | None = None,
    cameras_file: str | None = None,
) -> Path:
    view_list = list(views)
    manifest = {
        "format": "web4d-4dv",
        "version": "0.3",
        "render_mode": "video-matrix",
        "project_id": config.project_id,
        "run_id": config.run_id,
        "source_asset": config.source_name,
        "engine": config.engine,
        "engine_meta": engine_meta or {},
        "trajectory": config.trajectory,
        "radius": config.radius,
        "height": config.height,
        "views": len(view_list),
        "fps": config.fps,
        "duration_sec": config.duration_sec,
        "created_at": datetime.now(timezone.utc).isoformat(),
        "view_details": [v.model_dump() for v in view_list],
        "cameras_file": cameras_file,
    }
    path = work_dir / "manifest.json"
    path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
    return path


def zip_artifact(work_dir: Path, output_zip: Path) -> Path:
    output_zip.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(output_zip, "w", zipfile.ZIP_DEFLATED) as zf:
        for path in sorted(work_dir.rglob("*")):
            if path.is_file():
                zf.write(path, path.relative_to(work_dir).as_posix())
    return output_zip
