"""4DGS 提交：多帧 PLY → 4DGS（sequence_fit → to_onnx）→ 作品墙。

一个提交 = 一个作品；作品含 1..N 个动作，每个动作是一组有序 PLY 帧。
每个动作单独成卡（4D 常是多动作，先保证每段可独立播放/审核）。
"""
from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import quote

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from pydantic import BaseModel

router = APIRouter(tags=["submissions"])

_PROJECT = Path(__file__).resolve().parents[4]
_PY = _PROJECT / ".venv" / "Scripts" / "python.exe"
_PY = _PY if _PY.exists() else Path(sys.executable)
_STATE = _PROJECT / "runtime" / "submissions"
_ASSETS = _PROJECT / "models" / "4DGS" / "submissions"
_INDEX = _STATE / "index.json"
_JOBS = _STATE / "jobs"
for d in (_STATE, _ASSETS, _JOBS):
    d.mkdir(parents=True, exist_ok=True)

_LOCK = threading.RLock()
_JOB_CACHE: dict[str, dict[str, Any]] = {}
MAX_TOTAL = 4 * 1024 * 1024 * 1024
MAX_FILE = 1024 * 1024 * 1024
MAX_FILES = 2000
MIN_FRAMES = 2


class ActionIn(BaseModel):
    name: str
    duration: float | None = None
    frame_indexes: list[int]


class ConfigIn(BaseModel):
    title: str
    description: str = ""
    fps: float = 24
    license_ok: bool = False
    allow_few_frames: bool = False
    actions: list[ActionIn]


class PublishIn(BaseModel):
    """确认上墙时保存的初始姿态（与引擎 ?rot/pos/scale 一致）。"""
    rotation: list[float] = [0.0, 0.0, 0.0]
    position: list[float] = [0.0, 0.0, 0.0]
    scale: float = 1.0


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _slug(s: str, fallback: str = "asset") -> str:
    v = re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")
    return v or fallback


def _job_path(jid: str) -> Path:
    return _JOBS / f"{jid}.json"


def _save_job(job: dict[str, Any]) -> None:
    with _LOCK:
        _JOB_CACHE[job["id"]] = job
        tmp = _job_path(job["id"]).with_suffix(".json.tmp")
        tmp.write_text(json.dumps(job, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(_job_path(job["id"]))


def _load_job(jid: str) -> dict[str, Any] | None:
    with _LOCK:
        if jid in _JOB_CACHE:
            return _JOB_CACHE[jid]
    p = _job_path(jid)
    if not p.is_file():
        return None
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return None


def _stage(items: list[dict[str, Any]]) -> None:
    with _LOCK:
        cur = {"v": 1, "items": []}
        if _INDEX.is_file():
            try:
                cur = json.loads(_INDEX.read_text(encoding="utf-8"))
            except Exception:  # noqa: BLE001
                pass
        keep = [x for x in cur.get("items", []) if x.get("id") not in {i["id"] for i in items}]
        cur = {"v": 1, "items": keep + items}
        tmp = _INDEX.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(cur, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(_INDEX)


def _poster_svg(title: str, action: str) -> str:
    safe = (title + " · " + action).replace("&", "&amp;").replace("<", "&lt;")
    return f'''<svg xmlns="http://www.w3.org/2000/svg" width="480" height="360">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
<stop offset="0" stop-color="#101521"/><stop offset="1" stop-color="#3b2a55"/></linearGradient></defs>
<rect width="480" height="360" fill="url(#g)"/>
<text x="28" y="300" fill="#eef0f6" font-family="sans-serif" font-size="24" font-weight="700">{safe}</text>
<text x="28" y="330" fill="#9aa3b8" font-family="sans-serif" font-size="14">4DGS · 用户提交</text>
</svg>'''


def _run(cmd: list[str], cwd: Path, timeout: int = 1800) -> subprocess.CompletedProcess:
    r = subprocess.run([str(x) for x in cmd], cwd=cwd, capture_output=True,
                       text=True, encoding="utf-8", errors="replace", timeout=timeout)
    if r.returncode != 0:
        tail = (r.stdout or "").splitlines()[-20:] + (r.stderr or "").splitlines()[-20:]
        raise RuntimeError("命令失败：" + " ".join(cmd[:3]) + "\n" + "\n".join(tail))
    return r


def _set(job: dict[str, Any], **kw: Any) -> None:
    job.update(kw)
    job["updated_at"] = _now()
    _save_job(job)


def _build(job_id: str, cfg: ConfigIn, plan: list[dict[str, Any]], work_slug: str,
           asset_dir: Path, job_dir: Path, poster_ext: str | None) -> None:
    job = _load_job(job_id) or {"id": job_id, "actions": []}
    _set(job, status="running", message="开始构建", progress=0.02)
    results: list[dict[str, Any]] = []
    failed = 0
    for ai, act in enumerate(cfg.actions):
        a = job["actions"][ai]
        a.update(status="running", progress=0.1, message="拟合运动学")
        _set(job, progress=0.05 + 0.85 * ai / max(1, len(cfg.actions)))
        action_dir = Path(plan[ai]["dir"])
        action_slug = plan[ai]["slug"]
        duration = plan[ai]["duration"]
        try:
            tmp4d = action_dir / "scene.4dgs"
            fit_cmd = [_PY, "tools/4dgs/sequence_fit.py", "fit", "--dir", str(action_dir),
                       "--duration", str(duration), "-o", str(tmp4d)]
            if cfg.allow_few_frames:
                fit_cmd.append("--allow-few-frames")
            _run(fit_cmd, _PROJECT)
            onnx = asset_dir / f"{action_slug}.onnx"
            motion = asset_dir / f"{action_slug}.motion.bin"
            report = asset_dir / f"{action_slug}.report.json"
            a.update(progress=0.55, message="导出 ONNX + motion.bin")
            _set(job)
            _run([_PY, "tools/4dgs/to_onnx.py", str(tmp4d), "--out", str(onnx),
                  "--mode", "native4d", "--motion-out", str(motion), "--report", str(report)],
                 _PROJECT)
            info = json.loads(report.read_text(encoding="utf-8"))
            n = int(info.get("num_points") or 0)
            sh_deg = int(info.get("sh_degree") or 0)
            span = float(info.get("span_seconds") or duration)
            meta = {
                "v": 1, "slug": action_slug, "title": act.name, "work": cfg.title,
                "N": n, "sh": {"deg": sh_deg, "coeffs": 3 * (sh_deg + 1) ** 2},
                "duration": span, "normalize": info.get("normalize"),
                "fps": cfg.fps, "built_at": _now(),
            }
            (asset_dir / f"{action_slug}.meta.json").write_text(
                json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
            if poster_ext:
                poster_rel = f"4DGS/submissions/{work_slug}/poster{poster_ext}"
            else:
                svg = asset_dir / f"{action_slug}.svg"
                svg.write_text(_poster_svg(cfg.title, act.name), encoding="utf-8")
                poster_rel = f"4DGS/submissions/{work_slug}/{action_slug}.svg"
            item = {
                "id": f"sub-{work_slug}-{action_slug}",
                "job_id": job_id, "work_title": cfg.title, "action": act.name,
                "title": cfg.title if len(cfg.actions) == 1 else f"{cfg.title} · {act.name}",
                "description": cfg.description, "created_at": _now(),
                "asset_rel": f"4DGS/submissions/{work_slug}/{action_slug}.onnx",
                "motion_rel": f"4DGS/submissions/{work_slug}/{action_slug}.motion.bin",
                "poster_rel": poster_rel, "duration": round(span, 3), "fps": cfg.fps,
                "frames": len(cfg.actions[ai].frame_indexes),
                "points": n, "sh_deg": sh_deg,
                "bbox": info.get("pos_bbox"),
                "published": False,
                "rotation": [0, 0, 0], "position": [0, 0, 0], "scale": 1.0,
            }
            results.append(item)
            a.update(status="succeeded", progress=1.0, message=f"{n:,} 点 · {span:.1f}s",
                     item_id=item["id"])
        except Exception as e:  # noqa: BLE001
            failed += 1
            a.update(status="failed", progress=0.0, message=str(e)[:300])
        _set(job, progress=0.05 + 0.9 * (ai + 1) / max(1, len(cfg.actions)))
    if results:
        _stage(results)
    job["results"] = results
    _set(job, progress=1.0,
         status="succeeded" if failed == 0 else ("partial" if results else "failed"),
         message=f"完成 {len(results)}/{len(cfg.actions)} 个动作" + (f"，{failed} 个失败" if failed else ""))


def _ply_vertex_count(path: Path) -> int:
    """只读 PLY 头里的 element vertex N；用于构建前快速拒绝“帧点数不一致”。"""
    with path.open("rb") as f:
        head = f.read(2048).decode("ascii", "ignore")
    m = re.search(r"element\s+vertex\s+(\d+)", head)
    return int(m.group(1)) if m else -1


@router.post("/submissions")
async def create_submission(
    files: list[UploadFile] = File(...),
    config: str = Form(...),
    poster: UploadFile | None = File(None),
) -> dict[str, Any]:
    try:
        cfg = ConfigIn.model_validate_json(config)
    except Exception as e:  # noqa: BLE001
        raise HTTPException(422, f"config 非法：{e}") from e
    if not cfg.title.strip():
        raise HTTPException(422, "作品名称必填")
    if not cfg.license_ok:
        raise HTTPException(422, "必须确认拥有素材授权")
    if not (1 <= len(cfg.actions) <= 32):
        raise HTTPException(422, "动作数需在 1..32")
    if len(files) > MAX_FILES:
        raise HTTPException(413, f"帧数过多（>{MAX_FILES}）")
    used: set[int] = set()
    for act in cfg.actions:
        if len(act.frame_indexes) < MIN_FRAMES:
            raise HTTPException(422, f"动作「{act.name}」至少需要 {MIN_FRAMES} 帧")
        if len(act.frame_indexes) < 12 and not cfg.allow_few_frames:
            raise HTTPException(422, f"动作「{act.name}」只有 {len(act.frame_indexes)} 帧；"
                                     "少于 12 帧 σT 不可辨识，请补帧或勾选“允许少帧（质量不保证）”")
        for i in act.frame_indexes:
            if not (0 <= i < len(files)) or i in used:
                raise HTTPException(422, "frame_indexes 越界或重复")
            used.add(i)
        if act.duration is not None and act.duration <= 0:
            raise HTTPException(422, "duration 必须 >0")
    if used != set(range(len(files))):
        raise HTTPException(422, "所有上传文件都必须被动作引用，且不能遗漏")

    jid = uuid.uuid4().hex
    work_slug = f"{_slug(cfg.title)}-{jid[:6]}"
    job_dir = _JOBS / jid
    asset_dir = _ASSETS / work_slug
    job_dir.mkdir(parents=True, exist_ok=False)
    asset_dir.mkdir(parents=True, exist_ok=False)

    # 每个动作的帧目录：frame_00001.ply… 文件名决定顺序
    plan: list[dict[str, Any]] = []
    action_names: set[str] = set()
    for ai, act in enumerate(cfg.actions):
        slug = _slug(act.name, f"action-{ai + 1}")
        base = slug
        n = 2
        while slug in action_names:
            slug = f"{base}-{n}"; n += 1
        action_names.add(slug)
        d = job_dir / "actions" / slug
        d.mkdir(parents=True, exist_ok=True)
        plan.append({"slug": slug, "dir": str(d), "duration": float(act.duration or (len(act.frame_indexes) / max(1, cfg.fps)))})
    index_action = {i: ai for ai, act in enumerate(cfg.actions) for i in act.frame_indexes}
    order_in_action: dict[int, int] = {}
    for ai, act in enumerate(cfg.actions):
        for k, i in enumerate(act.frame_indexes, start=1):
            order_in_action[i] = k

    total = 0
    for i, uf in enumerate(files):
        name = Path(uf.filename or "").name
        if not name.lower().endswith(".ply"):
            raise HTTPException(415, f"只接受 .ply：{name}")
        ai = index_action[i]
        dest = Path(plan[ai]["dir"]) / f"frame_{order_in_action[i]:05d}.ply"
        size = 0
        with dest.open("wb") as out:
            head = b""
            while True:
                chunk = await uf.read(1024 * 1024)
                if not chunk:
                    break
                if not head:
                    head = chunk[:3]
                    if head != b"ply":
                        raise HTTPException(415, f"不是 PLY 文件：{name}")
                size += len(chunk)
                total += len(chunk)
                if size > MAX_FILE or total > MAX_TOTAL:
                    raise HTTPException(413, "文件/总量超出限制")
                out.write(chunk)
        if size == 0:
            raise HTTPException(400, f"空文件：{name}")
    poster_ext = None
    if poster is not None and poster.filename:
        ext = Path(poster.filename).suffix.lower()
        if ext not in (".png", ".jpg", ".jpeg", ".webp"):
            raise HTTPException(415, "海报只接受 png/jpg/webp")
        target = asset_dir / f"poster{ext}"
        with target.open("wb") as out:
            while True:
                chunk = await poster.read(1024 * 1024)
                if not chunk:
                    break
                if target.stat().st_size + len(chunk) > 20 * 1024 * 1024:
                    raise HTTPException(413, "海报 >20MB")
                out.write(chunk)
        poster_ext = ext

    # 构建前预检：同一动作的各帧点数必须一致（sequence_fit 也会拒绝，但这里更早、
    # 更明确指出是哪一帧；不一致的帧即使能转码也会让运动学拟合失效）。
    for ai, act in enumerate(cfg.actions):
        counts = []
        for f in sorted(Path(plan[ai]["dir"]).glob("frame_*.ply")):
            n = _ply_vertex_count(f)
            counts.append((f.name, n))
        bad = [x for x in counts if x[1] <= 0 or x[1] != counts[0][1]]
        if bad:
            shutil.rmtree(job_dir, ignore_errors=True)
            shutil.rmtree(asset_dir, ignore_errors=True)
            raise HTTPException(422, f"动作「{act.name}」帧点数不一致或无法解析：{bad[:3]}（首帧 {counts[0][1]}）")

    job = {
        "id": jid, "status": "queued", "title": cfg.title, "work_slug": work_slug,
        "created_at": _now(), "updated_at": _now(), "progress": 0.01, "message": "排队中",
        "actions": [{"name": a.name, "frames": len(a.frame_indexes), "duration": p["duration"],
                     "status": "queued", "progress": 0.0, "message": ""}
                    for a, p in zip(cfg.actions, plan)],
        "results": [], "error": None,
    }
    _save_job(job)
    threading.Thread(target=_build, args=(jid, cfg, plan, work_slug, asset_dir, job_dir, poster_ext),
                     daemon=True).start()
    return job


@router.get("/submissions/{job_id}")
async def get_submission(job_id: str) -> dict[str, Any]:
    job = _load_job(job_id)
    if not job:
        raise HTTPException(404, "submission not found")
    return job


@router.get("/submissions")
async def list_submissions() -> dict[str, Any]:
    if not _INDEX.is_file():
        return {"v": 1, "items": []}
    return json.loads(_INDEX.read_text(encoding="utf-8"))


@router.post("/submissions/{item_id}/publish")
def publish_submission(item_id: str, body: PublishIn) -> dict[str, Any]:
    if len(body.rotation) != 3 or len(body.position) != 3:
        raise HTTPException(422, "rotation/position 必须各 3 个数")
    vals = [*body.rotation, *body.position, float(body.scale)]
    if not all(isinstance(v, (int, float)) and v == v and abs(v) < 1e5 for v in vals):
        raise HTTPException(422, "姿态参数非法")
    with _LOCK:
        if not _INDEX.is_file():
            raise HTTPException(404, "index missing")
        cur = json.loads(_INDEX.read_text(encoding="utf-8"))
        item = next((x for x in cur.get("items", []) if x.get("id") == item_id), None)
        if item is None:
            raise HTTPException(404, "submission not found")
        if not (_PROJECT / "models" / str(item.get("asset_rel") or "")).is_file():
            raise HTTPException(409, "asset missing")
        frames = item.get("frames")
        if frames is None:
            raise HTTPException(409, "缺少帧数元数据，无法确认正式资产 ≥12 帧；请重新构建")
        if int(frames) < 12:
            raise HTTPException(409, f"正式上墙至少需要 12 帧（当前 {int(frames)} 帧）；请补帧后重建，少帧只能作为预览草稿")
        item.update(published=True, rotation=[float(v) for v in body.rotation],
                    position=[float(v) for v in body.position], scale=float(body.scale))
        tmp = _INDEX.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(cur, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(_INDEX)
        return item


@router.delete("/submissions/{item_id}")
async def delete_submission(item_id: str) -> dict[str, Any]:
    with _LOCK:
        if not _INDEX.is_file():
            raise HTTPException(404, "not found")
        cur = json.loads(_INDEX.read_text(encoding="utf-8"))
        before = len(cur.get("items", []))
        cur["items"] = [x for x in cur.get("items", []) if x.get("id") != item_id]
        if len(cur["items"]) == before:
            raise HTTPException(404, "not found")
        tmp = _INDEX.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(cur, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(_INDEX)
    return {"ok": True}
