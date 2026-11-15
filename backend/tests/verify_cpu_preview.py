"""CPU 2.5D 预览引擎闭环验证：无 GPU、真实源视频、帧矩阵资产。"""
from __future__ import annotations

import os
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
_TMP = Path(tempfile.mkdtemp(prefix="web4d_cpu_"))
os.environ["WEB4D_DATABASE_URL"] = f"sqlite+aiosqlite:///{_TMP.as_posix()}/web4d.db"
os.environ["WEB4D_STORAGE_ROOT"] = str(_TMP / "storage")

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402
from app.core.config import settings  # noqa: E402


def main() -> None:
    demo = Path(__file__).resolve().parents[2] / "frontend" / "public" / "demo" / "1.mp4"
    assert demo.is_file(), demo
    with TestClient(app) as client:
        r = client.post("/api/v1/projects", json={"name": "cpu-preview-verify"})
        assert r.status_code == 201, r.text
        pid = r.json()["id"]
        r = client.post(
            f"/api/v1/projects/{pid}/source",
            files={"file": ("source.mp4", demo.read_bytes(), "video/mp4")},
        )
        assert r.status_code == 201, r.text
        sid = r.json()["id"]

        engines = client.get("/api/v1/engines").json()["items"]
        cpu = next(e for e in engines if e["key"] == "cpu-preview")
        assert cpu["enabled"] is True

        r = client.post(
            "/api/v1/generation/run",
            json={
                "project_id": pid,
                "source_asset_id": sid,
                "views": 6,
                "duration_sec": 3.0,
                "backend": "cpu-preview",
            },
        )
        assert r.status_code == 202, r.text
        task_id = r.json()["id"]
        task = {}
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            tasks = client.get("/api/v1/generation/tasks").json()
            task = next((t for t in tasks if t["id"] == task_id), {})
            if task.get("status") in {"done", "failed"}:
                break
            time.sleep(0.1)
        assert task.get("status") == "done", task

        assets = client.get("/api/v1/assets", params={"project_id": pid}).json()["items"]
        asset = next(a for a in assets if a["kind"] == "video_matrix")
        manifest_response = client.get(asset["manifest_path"])
        assert manifest_response.status_code == 200, manifest_response.text
        manifest = manifest_response.json()
        assert manifest["engine"] == "cpu-preview"
        assert manifest["render_mode"] == "frames"
        assert manifest["views"] == 6
        assert len(manifest["index"]) == 6
        assert len(manifest["index"][0]) == manifest["time_steps"]
        frame = client.get(
            asset["manifest_path"].rsplit("/", 1)[0]
            + "/"
            + manifest["index"][0][0]
        )
        assert frame.status_code == 200 and frame.headers["content-type"].startswith("image/")
        runs = client.get("/api/v1/generation/runs", params={"project_id": pid}).json()
        assert len(runs) == 1 and runs[0]["status"] == "done" and runs[0]["asset_id"]

        out_dir = Path(settings.storage_root) / "outputs" / pid
        assert out_dir.exists(), "generated asset directory should exist"
        deleted = client.delete(f"/api/v1/projects/{pid}")
        assert deleted.status_code == 200, deleted.text
        assert not out_dir.exists(), "project delete should remove generated files"
        remaining = client.get("/api/v1/assets", params={"project_id": pid}).json()
        assert remaining["total"] == 0, remaining
        print(
            "[PASS] cpu-preview:",
            {
                "views": manifest["views"],
                "time_steps": manifest["time_steps"],
                "engine": manifest["engine"],
                "project_cascade": True,
            },
        )


if __name__ == "__main__":
    main()
