"""GPU Worker 控制面回归（不依赖 GPU，验证任务/进度/ZIP/manifest）。"""
from __future__ import annotations

import io
import json
import os
import sys
import tempfile
import time
import zipfile
from pathlib import Path

_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(_ROOT))
_TMP = Path(tempfile.mkdtemp(prefix="web4d_worker_"))
os.environ["WEB4D_WORKER_DRY_RUN"] = "1"
os.environ["WEB4D_WORKER_JOBS_ROOT"] = str(_TMP / "jobs")
os.environ["WEB4D_WORKER_DEMO_VIDEO_DIR"] = str(
    _ROOT.parent / "frontend" / "public" / "demo"
)

from fastapi.testclient import TestClient  # noqa: E402

from worker.main import app  # noqa: E402


def main() -> None:
    demo = _ROOT.parent / "frontend" / "public" / "demo" / "1.mp4"
    assert demo.is_file(), f"demo missing: {demo}"
    config = {
        "project_id": "worker-test",
        "run_id": "run-test",
        "source_name": "1.mp4",
        "engine": "4danyone",
        "views": 6,
        "duration_sec": 10.0,
        "fps": 24,
        "trajectory": "orbit",
        "radius": 2.0,
        "height": 1.2,
    }
    with TestClient(app) as client:
        health = client.get("/health")
        assert health.status_code == 200 and health.json()["dry_run"] is True

        bad_config = {**config, "views": 5}
        bad = client.post(
            "/v1/jobs",
            files={"file": ("1.mp4", demo.read_bytes(), "video/mp4")},
            data={"config": json.dumps(bad_config)},
        )
        assert bad.status_code == 422, bad.text

        r = client.post(
            "/v1/jobs",
            files={"file": ("1.mp4", demo.read_bytes(), "video/mp4")},
            data={"config": json.dumps(config)},
        )
        assert r.status_code == 202, r.text
        job_id = r.json()["id"]
        state = {}
        for _ in range(200):
            state = client.get(f"/v1/jobs/{job_id}").json()
            if state["status"] in {"succeeded", "failed", "cancelled"}:
                break
            time.sleep(0.05)
        assert state["status"] == "succeeded", state
        assert state["progress"] == 1.0

        artifact = client.get(f"/v1/jobs/{job_id}/artifact")
        assert artifact.status_code == 200
        zf = zipfile.ZipFile(io.BytesIO(artifact.content))
        names = set(zf.namelist())
        assert {"manifest.json", "cameras.json", "views/00.mp4"} <= names
        manifest = json.loads(zf.read("manifest.json"))
        assert manifest["render_mode"] == "video-matrix"
        assert manifest["views"] == 6
        assert len(manifest["view_details"]) == 6
        assert manifest["engine_meta"]["dry_run"] is True
        print("[PASS] GPU worker dry-run: job, artifact, video-matrix manifest OK")


if __name__ == "__main__":
    main()
