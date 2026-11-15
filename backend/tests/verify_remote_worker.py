"""真实 HTTP 控制面验证：FastAPI -> GPU Worker -> ZIP -> video-matrix 资产。

前置：启动 gpu-worker 的 dry-run 服务，并设置：
  WEB4D_GPU_WORKER_URL=http://127.0.0.1:8010
  WEB4D_GPU_WORKER_POLL_SEC=0.2
运行：python tests/verify_remote_worker.py
"""
from __future__ import annotations

import json
import os
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))  # backend/

_TMP = Path(tempfile.mkdtemp(prefix="web4d_remote_"))
os.environ["WEB4D_DATABASE_URL"] = f"sqlite+aiosqlite:///{_TMP.as_posix()}/web4d.db"
os.environ["WEB4D_STORAGE_ROOT"] = str(_TMP / "storage")
os.environ.setdefault("WEB4D_GPU_WORKER_URL", "http://127.0.0.1:8010")
os.environ.setdefault("WEB4D_GPU_WORKER_POLL_SEC", "0.2")
os.environ.setdefault("WEB4D_ALLOW_DRY_RUN_WORKER", "true")

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402


def main() -> None:
    demo = Path(__file__).resolve().parents[2] / "frontend" / "public" / "demo" / "1.mp4"
    assert demo.is_file(), f"demo video missing: {demo}"
    with TestClient(app) as client:
        r = client.post("/api/v1/projects", json={"name": "remote-worker-verify"})
        assert r.status_code == 201, r.text
        pid = r.json()["id"]

        r = client.post(
            f"/api/v1/projects/{pid}/source",
            files={"file": ("source.mp4", demo.read_bytes(), "video/mp4")},
        )
        assert r.status_code == 201, r.text
        sid = r.json()["id"]

        engines = client.get("/api/v1/engines").json()["items"]
        engine = next((e for e in engines if e["key"] == "4danyone"), None)
        assert engine is not None, "4danyone engine missing"
        assert engine["enabled"], "4danyone must be enabled when WEB4D_GPU_WORKER_URL is set"

        r = client.post(
            "/api/v1/generation/run",
            json={
                "project_id": pid,
                "source_asset_id": sid,
                "views": 6,
                "duration_sec": 5.0,
                "backend": "4danyone",
            },
        )
        assert r.status_code == 202, r.text
        task_id = r.json()["id"]
        task = {}
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline:
            tasks = client.get("/api/v1/generation/tasks").json()
            task = next((t for t in tasks if t["id"] == task_id), {})
            if task.get("status") in {"done", "failed"}:
                break
            time.sleep(0.1)
        assert task.get("status") == "done", task
        assert task.get("progress") == 1.0, task

        assets = client.get("/api/v1/assets", params={"project_id": pid}).json()["items"]
        generated = [a for a in assets if a["kind"] == "video_matrix"]
        assert generated, "no generated asset"
        asset = generated[0]
        assert asset["manifest_path"].startswith(f"/outputs/{pid}/")

        manifest_response = client.get(asset["manifest_path"])
        assert manifest_response.status_code == 200, manifest_response.text
        manifest = manifest_response.json()
        assert manifest["render_mode"] == "video-matrix", manifest
        assert manifest["views"] == 6, manifest
        assert len(manifest["view_details"]) == 6, manifest
        assert manifest["engine_meta"]["dry_run"] is True

        base = asset["manifest_path"].rsplit("/", 1)[0]
        video = client.get(f"{base}/{manifest['view_details'][0]['video']}")
        assert video.status_code == 200, video.text
        assert len(video.content) > 1000, "video artifact is empty"

        runs = client.get(
            "/api/v1/generation/runs", params={"project_id": pid}
        ).json()
        assert len(runs) == 1 and runs[0]["status"] == "done", runs
        assert runs[0]["asset_id"] == asset["id"], runs[0]
        print(
            "[PASS] remote worker video-matrix:",
            json.dumps(
                {
                    "manifest": asset["manifest_path"],
                    "views": manifest["views"],
                    "video_bytes": len(video.content),
                    "engine": manifest["engine"],
                },
                ensure_ascii=False,
            ),
        )


if __name__ == "__main__":
    main()
