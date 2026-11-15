"""验证真实 4DAnyone Runner 的输出契约（不需要 GPU/模型权重）。

本地伪仓库只模拟官方推理脚本的输出目录结构：
  <clip>/videos/00.mp4 ...
  <clip>/cameras.json
  <clip>/metadata.json
"""
from __future__ import annotations

import asyncio
import json
import os
import sys
import tempfile
from pathlib import Path

_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(_ROOT))
_TMP = Path(tempfile.mkdtemp(prefix="web4d_real_runner_"))
os.environ["WEB4D_WORKER_DRY_RUN"] = "0"
os.environ["WEB4D_WORKER_JOBS_ROOT"] = str(_TMP / "jobs")

from worker.config import settings  # noqa: E402
from worker.runners import FourDAnyoneRunner  # noqa: E402
from worker.schemas import JobConfig  # noqa: E402


def _make_fake_repo(root: Path) -> None:
    root.mkdir(parents=True, exist_ok=True)
    (root / "inference.py").write_text(
        """
import argparse, json, os, shutil
p = argparse.ArgumentParser()
p.add_argument('--video_path', required=True)
p.add_argument('--output_dir', required=True)
p.add_argument('--views_per_layer', type=int, default=6)
p.add_argument('--seed', type=int, default=0)
a = p.parse_args()
out = os.path.abspath(a.output_dir)
os.makedirs(os.path.join(out, 'videos'), exist_ok=True)
for i in range(a.views_per_layer):
    shutil.copy2(a.video_path, os.path.join(out, 'videos', f'{i:02d}.mp4'))
cameras = {'camera_model':'OPENCV','world_frame':'canonical','camera_frame':'opencv',
           'front_camera_ids':[0], 'framing':{}, 'cameras':[]}
for i in range(a.views_per_layer):
    cameras['cameras'].append({
        'camera_id': i, 'layer_index': 0, 'pitch': 15, 'yaw': i * 60.0,
        'K': [[1,0,0],[0,1,0],[0,0,1]],
        'camera_to_world': [[1,0,0,0],[0,1,0,0],[0,0,1,0],[0,0,0,1]],
        'image_width': 1920, 'image_height': 1080,
    })
open(os.path.join(out, 'cameras.json'), 'w').write(json.dumps(cameras))
open(os.path.join(out, 'metadata.json'), 'w').write(json.dumps({'output': {'target_views': a.views_per_layer}}))
""".strip(),
        encoding="utf-8",
    )


async def _run() -> None:
    repo = _TMP / "fake-4danyone"
    _make_fake_repo(repo)
    settings.four_d_anyone_root = str(repo)
    settings.python_bin = sys.executable
    demo = Path(__file__).resolve().parents[2] / "frontend" / "public" / "demo" / "1.mp4"
    assert demo.is_file(), demo
    job_dir = _TMP / "job"
    job_dir.mkdir()
    config = JobConfig(
        project_id="real-runner-test",
        run_id="run-001",
        source_name="1.mp4",
        engine="4danyone",
        views=6,
        duration_sec=3.0,
        fps=24,
    )
    work_dir = await FourDAnyoneRunner().run(job_dir, demo, config)
    manifest = json.loads((work_dir / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["render_mode"] == "video-matrix"
    assert manifest["views"] == 6
    assert len(manifest["view_details"]) == 6
    assert (work_dir / "cameras.json").is_file()
    assert all((work_dir / view["video"]).is_file() for view in manifest["view_details"])
    assert manifest["view_details"][0]["pose"]["camera_to_world"]
    print(
        "[PASS] real 4DAnyone runner:",
        json.dumps(
            {
                "views": manifest["views"],
                "videos": len(manifest["view_details"]),
                "cameras": (work_dir / "cameras.json").is_file(),
                "pose": bool(manifest["view_details"][0]["pose"]),
            },
            ensure_ascii=False,
        ),
    )


if __name__ == "__main__":
    asyncio.run(_run())
