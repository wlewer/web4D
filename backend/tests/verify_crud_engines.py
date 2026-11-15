"""Web4D 标准化基座闭环验证（单次运行，零进程/零 curl 链）。

对应纪律：
- 220-dev-review-gate：动手新改动前，重跑上一步验证手段确认质量门通过。
- 210-verify-single-script：所有核验合并为一个脚本单次运行，禁止 ad-hoc 长链。

验证范围：
1. /health
2. /api/v1/engines 种子化（mock/freeorbit4d/cloudgpu，enabled 标志符合设计）
2.0 推理适配层契约：FreeOrbit4DAdapter(本地 CPU 占位) 与 MockAdapter 产出完全相同的 .4dv 契约
3. 通用 CRUD 全链路：projects 增/查/改/列/删 + assets 按 project_id 等值过滤
4. 分页信封 {items,total,page,page_size} 形状
5. 动态引擎路由：generation/run backend=mock 成功；backend=freeorbit4d 真实适配（CPU 占位）端到端成功；
  未知 backend 仍 500 且任务记为 failed（证明路由已接通、错误处理闭环）。
5b.1 静态服务路由：每次运行的 /outputs/<pid>/<run_id>/manifest.json 与帧可访问。
7. 源视频上传、采集棚 rig 持久化、生成消费 rig/源素材、失败日志不泄漏本机路径。
6. 模块技术台账（ModuleRegistry）：/api/v1/modules 种子化 ≥3 模块（阶段/开源技术/可优化点字段齐全）；
   /api/v1/module-changelog?module_id= 按 module_id 等值过滤返回版本痕迹（跨 agent 可追溯）。

运行：backend/.venv/Scripts/python tests/verify_crud_engines.py
"""
import os
import sys
import tempfile
import time
from pathlib import Path

# 隔离 DB 与 storage：测试不得读写正式开发库/正式产物目录
_TMP = tempfile.mkdtemp(prefix="web4d_verify_")
_TMP_PATH = Path(_TMP)
os.environ["WEB4D_DATABASE_URL"] = (
    f"sqlite+aiosqlite:///{_TMP_PATH.as_posix()}/web4d.db"
)
os.environ["WEB4D_STORAGE_ROOT"] = str(_TMP_PATH / "storage")
os.chdir(_TMP)
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))  # backend/

from fastapi.testclient import TestClient
from app.main import app

import asyncio
import json
import shutil
from pathlib import Path

from app.core.config import settings
from app.services.inference.adapter import FreeOrbit4DAdapter, MockAdapter, get_backend


def _wait_task(client: TestClient, task_id: str, timeout: float = 20.0) -> dict:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        tasks = client.get("/api/v1/generation/tasks").json()
        task = next((t for t in tasks if t["id"] == task_id), None)
        if task and task["status"] in {"done", "failed"}:
            return task
        time.sleep(0.05)
    raise AssertionError(f"task did not finish: {task_id}")


def _assert_manifest_contract(manifest_path: str, views: int, time_steps: int) -> None:
    m = json.loads(Path(manifest_path).read_text(encoding="utf-8"))
    assert m["format"] == "web4d-4dv", f"manifest format {m.get('format')}"
    assert m["views"] == views, f"views {m['views']} != {views}"
    assert m["time_steps"] == time_steps, f"time_steps {m['time_steps']} != {time_steps}"
    assert len(m["index"]) == views, "index 行数应为 views"
    assert all(len(row) == time_steps for row in m["index"]), "index 每行应为 time_steps"
    base = Path(manifest_path).parent
    for row in m["index"]:
        for rel in row:
            assert (base / rel).exists(), f"缺失帧文件: {rel}"


async def _verify_adapters() -> None:
    # 适配层契约：freeorbit4d（本地 CPU 占位）与 mock 产出完全相同的 .4dv 契约 → 编排/播放器零改动切换
    proj = "verify-fo4d"
    res = await FreeOrbit4DAdapter().run(proj, views=8, duration_sec=5.0, time_steps=6, fps=12)
    assert os.path.exists(res.manifest_path), "freeorbit4d 应产出 manifest"
    _assert_manifest_contract(res.manifest_path, 8, 6)

    mres = await MockAdapter().run("verify-fo4d-mock", views=8, duration_sec=5.0, time_steps=6, fps=12)
    _assert_manifest_contract(mres.manifest_path, 8, 6)

    # 动态引擎路由解析：freeorbit4d 不再 NotImplementedError
    assert isinstance(get_backend("freeorbit4d"), FreeOrbit4DAdapter)
    print("  freeorbit4d adapter: 契约==mock, 路由可解析 OK")

    # 清理适配层产生的本地产物，保持 storage 整洁
    for p in (Path(settings.storage_root) / "outputs" / proj,
              Path(settings.storage_root) / "outputs" / "verify-fo4d-mock"):
        shutil.rmtree(p, ignore_errors=True)


def main() -> None:
    asyncio.run(_verify_adapters())
    with TestClient(app) as client:
        # 1. health
        r = client.get("/health")
        assert r.status_code == 200 and r.json().get("status") == "ok", f"health {r.status_code}: {r.text}"

        # 2. engines 种子化
        r = client.get("/api/v1/engines")
        assert r.status_code == 200, r.text
        body = r.json()
        for k in ("items", "total", "page", "page_size"):  # 信封形状
            assert k in body, f"envelope missing {k}"
        keys = {e["key"]: e for e in body["items"]}
        for expected in ("mock", "4danyone", "freeorbit4d", "cloudgpu"):
            assert expected in keys, f"engine missing: {expected}"
        assert keys["mock"]["enabled"] is True
        assert keys["freeorbit4d"]["enabled"] is True
        assert keys["cloudgpu"]["enabled"] is False, "cloudgpu 应默认禁用（未注册适配器，防 500）"

        # 3. projects CRUD
        r = client.post("/api/v1/projects", json={"name": "闭环验证项目", "description": "review-gate"})
        assert r.status_code == 201, r.text
        pid = r.json()["id"]
        assert r.json()["description"] == "review-gate"

        r = client.get(f"/api/v1/projects/{pid}")
        assert r.status_code == 200 and r.json()["name"] == "闭环验证项目"

        r = client.put(f"/api/v1/projects/{pid}", json={"description": "已更新"})
        assert r.status_code == 200 and r.json()["description"] == "已更新"

        r = client.get("/api/v1/projects", params={"page": 1, "page_size": 5})
        assert r.status_code == 200 and r.json()["total"] >= 1

        # 3.1 采集棚 rig：默认值可读，修改后持久化且受边界约束
        r = client.get(f"/api/v1/studio/projects/{pid}/rig")
        assert r.status_code == 200 and r.json()["duration_sec"] == 10.0, r.text
        r = client.put(
            f"/api/v1/studio/projects/{pid}/rig",
            json={
                "camera_count": 6,
                "radius": 3.5,
                "height": 1.4,
                "trajectory": "spiral",
                "duration_sec": 5.0,
            },
        )
        assert r.status_code == 200 and r.json()["rig"]["camera_count"] == 6, r.text
        r = client.get(f"/api/v1/studio/projects/{pid}/rig")
        assert r.json()["trajectory"] == "spiral" and r.json()["radius"] == 3.5
        r = client.put(
            f"/api/v1/studio/projects/{pid}/rig",
            json={"camera_count": 99, "trajectory": "orbit"},
        )
        assert r.status_code == 422, "越界机位数应被 Pydantic 拒绝"

        # 3.2 源视频上传：格式/文件头/静态访问 + 非法类型拒绝
        video_bytes = b"\x00\x00\x00\x18ftypmp42" + b"\x00" * 256
        r = client.post(
            f"/api/v1/projects/{pid}/source",
            files={"file": ("source.mp4", video_bytes, "video/mp4")},
        )
        assert r.status_code == 201, r.text
        source = r.json()
        sid = source["id"]
        assert source["kind"] == "source_video"
        assert source["manifest_path"].startswith(f"/uploads/{pid}/")
        r = client.get(source["manifest_path"])
        assert r.status_code == 200, "上传源视频应可静态访问"
        r = client.post(
            f"/api/v1/projects/{pid}/source",
            files={"file": ("notes.txt", b"not a video", "text/plain")},
        )
        assert r.status_code == 415, "非视频文件应被拒绝"

        # 3.3 通用 Asset CRUD 可写 manifest_path，生成侧必须阻止 ../ 穿越
        r = client.post(
            "/api/v1/assets",
            json={
                "project_id": pid,
                "name": "恶意源素材",
                "kind": "source_video",
                "manifest_path": f"/uploads/{pid}/../../../Windows/win.ini",
            },
        )
        assert r.status_code == 201, r.text
        bad_source_id = r.json()["id"]
        r = client.post(
            "/api/v1/generation/run",
            json={"project_id": pid, "source_asset_id": bad_source_id, "backend": "mock"},
        )
        assert r.status_code == 400 and "invalid source asset path" in r.json()["detail"]
        client.delete(f"/api/v1/assets/{bad_source_id}")

        # 4. assets 按 project_id 等值过滤
        r = client.post("/api/v1/assets", json={"project_id": pid, "name": "资产A"})
        assert r.status_code == 201, r.text
        aid = r.json()["id"]
        r = client.get("/api/v1/assets", params={"project_id": pid})
        assert r.status_code == 200 and r.json()["total"] >= 2, r.text
        assert any(a["id"] == aid for a in r.json()["items"])
        r = client.get("/api/v1/assets", params={"project_id": "nonexistent"})
        assert r.json()["total"] == 0, "等值过滤应精确匹配"

        # 5. 动态引擎路由：同一源素材、rig 参数驱动生成
        # 不传 views/duration/trajectory，必须回落到项目 rig（6 / 5s / spiral）
        r = client.post(
            "/api/v1/generation/run",
            json={
                "project_id": pid,
                "source_asset_id": sid,
                "backend": "mock",
            },
        )
        assert r.status_code == 202, r.text
        assert r.json()["status"] == "running"
        first_task = _wait_task(client, r.json()["id"])
        assert first_task["status"] == "done", first_task

        # 5b. freeorbit4d 本地 CPU 占位：同一 HTTP 契约端到端成功
        r = client.post(
            "/api/v1/generation/run",
            json={
                "project_id": pid,
                "source_asset_id": sid,
                "views": 6,
                "backend": "freeorbit4d",
                "duration_sec": 5.0,
            },
        )
        assert r.status_code == 202, f"freeorbit4d 应提交: {r.status_code} {r.text}"
        second_task = _wait_task(client, r.json()["id"])
        assert second_task["status"] == "done", second_task

        # 5b.1 每次运行独立 manifest URL，静态可取且帧存在
        assets_body = client.get("/api/v1/assets", params={"project_id": pid}).json()
        generated = [
            a
            for a in assets_body["items"]
            if a["kind"] == "video_matrix"
            and a["manifest_path"].startswith(f"/outputs/{pid}/")
        ]
        assert len(generated) == 2, f"两次运行应产生两份独立资产: {generated}"
        assert generated[0]["manifest_path"] != generated[1]["manifest_path"]
        for asset in generated:
            mr = client.get(asset["manifest_path"])
            assert mr.status_code == 200, f"manifest 应可静态访问: {mr.status_code}"
            man = mr.json()
            assert man["views"] == 6, f"manifest views 应为 6: {man['views']}"
            assert man["duration_sec"] == 5.0, "生成应消费项目 rig 的时长"
            assert man["trajectory"] == "spiral", man.get("trajectory")
            assert man["radius"] == 3.5 and man["height"] == 1.4, "生成应消费 rig 半径/高度"
            assert man["source_asset"] == "source.mp4", man.get("source_asset")
            assert len(man["index"]) == 6 and len(man["index"][0]) == man["time_steps"]
            base = asset["manifest_path"].rsplit("/", 1)[0]
            fr = client.get(f"{base}/frames/v000_t000.jpg")
            assert fr.status_code == 200, f"帧应可静态访问: {fr.status_code}"
            assert fr.headers["content-type"].startswith("image/")
        print("  /outputs 静态路由: 每次运行的 manifest + 帧可访问 OK")

        runs = client.get(
            "/api/v1/generation/runs", params={"project_id": pid}
        ).json()
        assert len(runs) == 2, f"两次生成应保留两条运行历史: {runs}"
        assert all(r["status"] == "done" and r["asset_id"] for r in runs)
        print("  GenerationRun: 两次运行历史与资产关联 OK")

        # 5c. 未知引擎在任务创建前被拒绝
        r = client.post(
            "/api/v1/generation/run",
            json={"project_id": pid, "views": 6, "backend": "no_such_engine"},
        )
        assert r.status_code == 400, f"未知引擎应 400: {r.status_code}"

        # 5c.1 真实引擎没有源视频时必须拒绝，不能静默跑占位并显示成功
        r = client.post(
            "/api/v1/generation/run",
            json={"project_id": pid, "views": 6, "backend": "freeorbit4d"},
        )
        assert r.status_code == 400 and "requires a source video" in r.json()["detail"]

        # 5d. 已禁用引擎不可被执行
        er = client.post(
            "/api/v1/engines",
            json={"key": "disabled-test", "name": "禁用测试", "enabled": False},
        )
        assert er.status_code == 201, er.text
        disabled_id = er.json()["id"]
        r = client.post(
            "/api/v1/generation/run",
            json={"project_id": pid, "views": 6, "backend": "disabled-test"},
        )
        assert r.status_code == 400 and "disabled" in r.json()["detail"]
        client.delete(f"/api/v1/engines/{disabled_id}")

        # 6. 模块技术台账（ModuleRegistry）：跨 agent 可追溯「开发了什么/用什么技术/版本痕迹」
        r = client.get("/api/v1/modules")
        assert r.status_code == 200, r.text
        mods = r.json()["items"]
        assert len(mods) >= 5, f"应种子化 ≥5 个模块: {len(mods)}"
        assert {"studio-source-rig", "generation-guard"} <= {m["key"] for m in mods}
        need = {"id", "key", "name", "stage", "open_source_tech", "optimization_notes"}
        assert all(need <= set(m) for m in mods), f"模块字段缺失: {mods}"
        mid = mods[0]["id"]
        cr = client.get(f"/api/v1/module-changelog?module_id={mid}")
        assert cr.status_code == 200, cr.text
        clog = cr.json()["items"]
        assert clog and "version" in clog[0], "模块应含版本修复痕迹"
        cr = client.get("/api/v1/module-changelog", params={"module_id": "nonexistent"})
        assert cr.json()["total"] == 0, "module_id 等值过滤应精确匹配"
        print(f"  ModuleRegistry: {len(mods)} 模块已登记, {mods[0]['key']} 含 {len(clog)} 条版本痕迹 OK")

        # 清理
        client.delete(f"/api/v1/assets/{aid}")
        client.delete(f"/api/v1/projects/{pid}")
        # 清理 HTTP 路径生成的 freeorbit4d 产物（storage/outputs/<pid>）
        shutil.rmtree(Path(settings.storage_root) / "outputs" / pid, ignore_errors=True)

    print("[PASS] ALL CHECKS PASSED -- 标准化基座闭环验证通过")


if __name__ == "__main__":
    try:
        main()
    except AssertionError as e:
        print("[FAIL]", e)
        sys.exit(1)
