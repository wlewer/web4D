"""4DGS 提交：多帧 PLY → 4DGS（sequence_fit → to_onnx）→ 作品墙。

一个提交 = 一个作品；作品含 1..N 个动作，每个动作是一组有序 PLY 帧。
每个动作单独成卡（4D 常是多动作，先保证每段可独立播放/审核）。
"""
from __future__ import annotations

import json
import math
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
_PREVIEWS = _PROJECT / "frontend" / "public" / "previews"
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
    mode: str = "canonical"
    fps: float = 24
    license_ok: bool = False
    allow_few_frames: bool = False
    actions: list[ActionIn]


class PublishIn(BaseModel):
    """确认上墙时保存的初始姿态（与引擎 ?rot/pos/scale 一致）。"""
    rotation: list[float] = [0.0, 0.0, 0.0]
    position: list[float] = [0.0, 0.0, 0.0]
    scale: float = 1.0
    # 引擎相机 [px,py,pz,tx,ty,tz]（上墙时的实际视角）；有则下次打开/海报沿用
    camera: list[float] | None = None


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


def _sh_deg_from_ply(path: Path) -> int:
    return _ply_schema(path)[1]


def _ply_vertex_count(path: Path) -> int:
    """仅取点数（canonical 预检沿用宽松语义，不校验 Mode C 字段）。"""
    m = re.search(r"element\s+vertex\s+(\d+)", _ply_header_text(path))
    return int(m.group(1)) if m else -1


def _build_static(job_id: str, cfg: ConfigIn, plan: list[dict[str, Any]], work_slug: str,
                  asset_dir: Path, job_dir: Path, poster_ext: str | None) -> None:
    """Mode C：逐帧静态 3DGS，不拟合、不转码，只保存帧和内部清单。"""
    job = _load_job(job_id) or {"id": job_id, "actions": []}
    _set(job, status="running", message="保存逐帧静态 3DGS", progress=0.05)
    results: list[dict[str, Any]] = []
    failed = 0
    fps = float(cfg.fps or 12)
    for ai, act in enumerate(cfg.actions):
        a = job["actions"][ai]
        a.update(status="running", progress=0.1, message="保存帧")
        _set(job, progress=0.05 + 0.9 * ai / max(1, len(cfg.actions)))
        src_dir = Path(plan[ai]["dir"])
        action_slug = plan[ai]["slug"]
        dst_dir = asset_dir / action_slug
        dst_dir.mkdir(parents=True, exist_ok=True)
        duration = float(plan[ai]["duration"])
        try:
            files = sorted(src_dir.glob("time_*.ply"))
            if len(files) < 2:
                raise RuntimeError(f"动作「{act.name}」有效帧不足 2")
            points: list[int] = []
            shdegs: list[int] = []
            bad: list[str] = []
            for src in files:
                n, shd, err = _ply_schema(src)
                if err:
                    bad.append(f"{src.name}: {err}")
                points.append(n)
                shdegs.append(shd)
            if bad:
                raise RuntimeError(f"动作「{act.name}」帧头不合规：" + "；".join(bad[:4]))
            if any(n <= 0 for n in points):
                raise RuntimeError(f"动作「{act.name}」存在无法解析的 PLY")
            if len(set(shdegs)) > 1:
                raise RuntimeError(f"动作「{act.name}」帧 SH 阶数不一致：{sorted(set(shdegs))}")
            for src in files:
                shutil.copy2(src, dst_dir / src.name)
            if poster_ext:
                poster_rel = f"4DGS/submissions/{work_slug}/poster{poster_ext}"
            else:
                webp = asset_dir / f"{action_slug}.webp"
                if _render_ply_poster(dst_dir / files[0].name, webp):
                    poster_rel = f"4DGS/submissions/{work_slug}/{action_slug}.webp"
                else:
                    svg = asset_dir / f"{action_slug}.svg"
                    svg.write_text(_poster_svg(cfg.title, act.name), encoding="utf-8")
                    poster_rel = f"4DGS/submissions/{work_slug}/{action_slug}.svg"
            seq = {
                "v": 1, "mode": "static-3dgs-sequence",
                "case": cfg.title, "action": act.name,
                "fps": fps, "duration": duration,
                "frames": [{"t": round(i / fps, 6), "asset": f.name} for i, f in enumerate(files)],
            }
            (dst_dir / "sequence.json").write_text(json.dumps(seq, ensure_ascii=False, indent=2), encoding="utf-8")
            n0 = points[0]
            sh_deg = shdegs[0]
            item = {
                "id": f"sub-{work_slug}-{action_slug}",
                "job_id": job_id, "work_title": cfg.title, "action": act.name,
                "title": cfg.title if len(cfg.actions) == 1 else f"{cfg.title} · {act.name}",
                "description": cfg.description, "created_at": _now(),
                "mode": "static-3dgs-sequence",
                "asset_rel": f"4DGS/submissions/{work_slug}/{action_slug}/{files[0].name}",
                "sequence_rel": f"4DGS/submissions/{work_slug}/{action_slug}/sequence.json",
                "poster_rel": poster_rel, "duration": round(duration, 3), "fps": fps,
                "frames": len(files), "points": max(points), "sh_deg": sh_deg,
                "published": False,
                "rotation": [0, 0, 0], "position": [0, 0, 0], "scale": 1.0,
            }
            results.append(item)
            a.update(status="succeeded", progress=1.0, message=f"{len(files)} 帧 · {max(points):,} 点",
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
         message=f"完成 {len(results)}/{len(cfg.actions)} 个逐帧动作")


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


def _ply_header_text(path: Path, cap: int = 1 << 20) -> str:
    """读到 end_header 为止（上限 1MB），兼容长篇 comment 的导出器。"""
    chunks: list[bytes] = []
    total = 0
    with path.open("rb") as f:
        while total < cap:
            line = f.readline()
            if not line:
                break
            total += len(line)
            chunks.append(line)
            if line.strip() == b"end_header":
                break
    return b"".join(chunks).decode("ascii", "ignore")


_REQUIRED_PLY_FIELDS = (
    "x", "y", "z", "opacity",
    "scale_0", "scale_1", "scale_2",
    "rot_0", "rot_1", "rot_2", "rot_3",
    "f_dc_0", "f_dc_1", "f_dc_2",
)


def _ply_schema(path: Path) -> tuple[int, int, str | None]:
    """返回 (点数, SH 阶, 错误)。错误为 None 表示该帧头合规。"""
    head = _ply_header_text(path)
    if "format" not in head:
        return -1, 0, "缺少 PLY format 声明"
    m = re.search(r"element\s+vertex\s+(\d+)", head)
    if not m or int(m.group(1)) <= 0:
        return -1, 0, "缺少 element vertex 或点数为 0"
    props = set(re.findall(r"property\s+float\s+(\w+)", head))
    missing = [k for k in _REQUIRED_PLY_FIELDS if k not in props]
    if missing:
        return int(m.group(1)), 0, "缺少字段 " + ",".join(missing[:6])
    n_rest = len(re.findall(r"property\s+float\s+f_rest_", head))
    if n_rest not in (0, 9, 24, 45):
        return int(m.group(1)), 0, f"非法 SH 列数 f_rest={n_rest}（只允许 0/9/24/45）"
    return int(m.group(1)), {0: 0, 9: 1, 24: 2, 45: 3}[n_rest], None


def _pose_matrix(rot: list[float], pos: list[float], scale: float):
    """CPU 海报用：S·Rz·Ry·Rx·T。
    不含引擎的 FIX(y→-y)——那是抵消引擎投影多翻一次 Y 的补偿；
    这里用标准 Y-up 投影，供应商 PLY 的原始朝向反而与引擎观感一致。"""
    import numpy as np

    def rx(a: float):
        c, s = math.cos(a), math.sin(a)
        return np.array([[1, 0, 0, 0], [0, c, -s, 0], [0, s, c, 0], [0, 0, 0, 1]], float)

    def ry(a: float):
        c, s = math.cos(a), math.sin(a)
        return np.array([[c, 0, s, 0], [0, 1, 0, 0], [-s, 0, c, 0], [0, 0, 0, 1]], float)

    def rz(a: float):
        c, s = math.cos(a), math.sin(a)
        return np.array([[c, -s, 0, 0], [s, c, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]], float)

    trans = np.eye(4)
    trans[:3, 3] = pos
    scl = np.diag([scale, scale, scale, 1.0])
    rad = [math.radians(float(v)) for v in rot]
    return scl @ rz(rad[2]) @ ry(rad[1]) @ rx(rad[0]) @ trans


def _render_ply_frame(src: Path, rot: list[float] | None = None,
                      pos: list[float] | None = None, scale: float = 1.0,
                      cam: list[float] | None = None,
                      width: int = 960, height: int = 540):
    """单帧 PLY → PIL Image（CPU 点云投影）。失败返回 None。"""
    import numpy as np
    from PIL import Image

    rot = rot or [0.0, 0.0, 0.0]
    pos = pos or [0.0, 0.0, 0.0]
    try:
        with src.open("rb") as f:
            header: list[bytes] = []
            while True:
                line = f.readline()
                if not line:
                    return None
                header.append(line)
                if line.strip() == b"end_header":
                    break
            text = b"".join(header).decode("ascii", "ignore")
            if "binary_little_endian" not in text:
                return None
            n = int(re.search(r"element\s+vertex\s+(\d+)", text).group(1))
            props = [m.group(1) for m in re.finditer(r"property\s+float\s+(\w+)", text)]
            raw = f.read(n * 4 * len(props))
        if len(props) < 6 or len(raw) < n * 4 * len(props):
            return None
        vals = np.frombuffer(raw, dtype="<f4").reshape(n, len(props))
        ix = {name: i for i, name in enumerate(props)}
        need = ("x", "y", "z", "f_dc_0", "f_dc_1", "f_dc_2", "opacity")
        if any(k not in ix for k in need):
            return None

        pts = np.stack([vals[:, ix["x"]], vals[:, ix["y"]], vals[:, ix["z"]]], axis=1).astype(np.float64)
        pts = np.c_[pts, np.ones(n)]
        pts = pts @ _pose_matrix(rot, pos, scale).T
        xyz = pts[:, :3]
        dc = np.stack([vals[:, ix["f_dc_0"]], vals[:, ix["f_dc_1"]], vals[:, ix["f_dc_2"]]], axis=1)
        rgb = np.clip(0.5 + 0.28209479177387814 * dc, 0.0, 1.0)
        alpha = 1.0 / (1.0 + np.exp(-vals[:, ix["opacity"]]))
        keep = alpha > 0.08
        xyz, rgb = xyz[keep], rgb[keep]
        if len(xyz) < 32:
            return None

        lo = np.percentile(xyz, 1, axis=0)
        hi = np.percentile(xyz, 99, axis=0)
        center = (lo + hi) / 2.0
        half = np.maximum((hi - lo) / 2.0, 1e-3)
        fov_y = math.radians(50.0)
        aspect = width / height
        cam_pos = None
        if cam and len(cam) == 6 and all(math.isfinite(float(v)) for v in cam):
            # 引擎世界系 (FIX y→-y) → 本渲染原始系
            cam_pos = np.array([cam[0], -cam[1], cam[2]], float)
            center = np.array([cam[3], -cam[4], cam[5]], float)
            if np.linalg.norm(cam_pos - center) < 1e-4:
                cam_pos = None
        if cam_pos is None:
            fov_x = 2.0 * math.atan(math.tan(fov_y / 2.0) * aspect)
            dist = max(half[1] / math.tan(fov_y / 2.0), half[0] / math.tan(fov_x / 2.0)) * 1.12 + half[2]
            cam_pos = np.array([center[0], center[1] + half[1] * 0.08, center[2] + dist])

        forward = center - cam_pos
        forward /= max(np.linalg.norm(forward), 1e-9)
        right = np.cross(forward, np.array([0.0, 1.0, 0.0]))
        right /= max(np.linalg.norm(right), 1e-9)
        up = np.cross(right, forward)
        rel = xyz - cam_pos
        cam_xyz = np.stack([rel @ right, rel @ up, rel @ forward], axis=1)
        z = cam_xyz[:, 2]
        fpx = (height / 2.0) / math.tan(fov_y / 2.0)
        u = width / 2.0 + fpx * cam_xyz[:, 0] / np.maximum(z, 1e-6)
        v = height / 2.0 - fpx * cam_xyz[:, 1] / np.maximum(z, 1e-6)
        ok = (z > 0.05) & (u >= 0) & (u < width) & (v >= 0) & (v < height)
        if ok.sum() < 32:
            return None
        u, v, z, rgb = u[ok].astype(np.int32), v[ok].astype(np.int32), z[ok], rgb[ok]

        # 5x5 splat：远→近写入，近点覆盖远点（z-buffer 的近似）；缩略图更饱满
        offs = np.array([(dy, dx) for dy in range(-2, 3) for dx in range(-2, 3)])
        uu = (u[:, None] + offs[None, :, 1]).ravel()
        vv = (v[:, None] + offs[None, :, 0]).ravel()
        zz = np.repeat(z, len(offs))
        cc = np.repeat(rgb, len(offs), axis=0)
        valid = (uu >= 0) & (uu < width) & (vv >= 0) & (vv < height)
        flat = (vv * width + uu)[valid]
        order = np.argsort(-zz[valid])
        flat = flat[order]
        cc = cc[valid][order]
        img = np.zeros((height * width, 3), np.float32)
        img[flat] = cc
        img = img.reshape(height, width, 3)
        return Image.fromarray((img * 255.0).astype(np.uint8))
    except Exception:  # noqa: BLE001
        return None


def _render_ply_poster(src: Path, dst: Path, rot: list[float] | None = None,
                       pos: list[float] | None = None, scale: float = 1.0,
                       cam: list[float] | None = None,
                       width: int = 960, height: int = 540) -> bool:
    """CPU 点云投影生成首帧海报（WebP）。失败返回 False，由调用方回退 SVG。"""
    img = _render_ply_frame(src, rot, pos, scale, cam, width, height)
    if img is None:
        return False
    try:
        img.save(dst, "WEBP", quality=90, method=6)
        return dst.is_file() and dst.stat().st_size > 0
    except Exception:  # noqa: BLE001
        return False


def _render_sequence_preview(frames: list[Path], dst: Path, rot: list[float] | None = None,
                             pos: list[float] | None = None, scale: float = 1.0,
                             cam: list[float] | None = None,
                             width: int = 480, height: int = 270,
                             max_frames: int = 13) -> bool:
    """把整段序列均匀采样渲成动画 WebP，供作品墙悬停预览（同一镜头）。"""
    if not frames:
        return False
    step = max(1, math.ceil(len(frames) / max_frames))
    picked = frames[::step][:max_frames]
    imgs = []
    for f in picked:
        img = _render_ply_frame(f, rot, pos, scale, cam, width, height)
        if img is not None:
            imgs.append(img.convert("RGB"))
    if len(imgs) < 2:
        return False
    try:
        duration = max(50, int(round(2000 / len(imgs))))  # 约 2 秒循环
        imgs[0].save(dst, "WEBP", save_all=True, append_images=imgs[1:],
                     duration=duration, loop=0, quality=80, method=6)
        return dst.is_file() and dst.stat().st_size > 0
    except Exception:  # noqa: BLE001
        return False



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
    static_mode = cfg.mode == "static-3dgs-sequence"
    for act in cfg.actions:
        if len(act.frame_indexes) < MIN_FRAMES:
            raise HTTPException(422, f"动作「{act.name}」至少需要 {MIN_FRAMES} 帧")
        if not static_mode and len(act.frame_indexes) < 12 and not cfg.allow_few_frames:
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
        plan.append({"slug": slug, "dir": str(d), "duration": float(act.duration or ((len(act.frame_indexes) - 1) / max(1, cfg.fps)))})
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
        frame_name = (f"time_{order_in_action[i] - 1:05d}.ply" if cfg.mode == "static-3dgs-sequence"
                      else f"frame_{order_in_action[i]:05d}.ply")
        dest = Path(plan[ai]["dir"]) / frame_name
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

    # canonical 才要求同 N；Mode C 允许每帧点数不同。
    if not static_mode:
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
    target = _build_static if static_mode else _build
    threading.Thread(target=target, args=(jid, cfg, plan, work_slug, asset_dir, job_dir, poster_ext),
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
    if body.camera is not None:
        if len(body.camera) != 6 or not all(
                isinstance(v, (int, float)) and v == v and abs(v) < 1e6 for v in body.camera):
            raise HTTPException(422, "camera 必须 6 个有限数（pos+center）")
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
            raise HTTPException(409, "缺少帧数元数据，无法确认正式资产；请重新构建")
        mode = item.get("mode") or "canonical"
        if mode == "static-3dgs-sequence":
            if int(frames) < 2:
                raise HTTPException(409, "逐帧静态 3DGS 序列至少需要 2 帧")
        elif int(frames) < 12:
            raise HTTPException(409, f"正式上墙至少需要 12 帧（当前 {int(frames)} 帧）；请补帧后重建，少帧只能作为预览草稿")
        item.update(published=True, rotation=[float(v) for v in body.rotation],
                    position=[float(v) for v in body.position], scale=float(body.scale))
        if body.camera is not None:
            item["camera"] = [float(v) for v in body.camera]
        # 海报按最终姿态重渲染：卡片缩略图与上墙后的取景一致，避免“没有海报效果”
        if mode == "static-3dgs-sequence":
            first = _PROJECT / "models" / str(item["asset_rel"])
            poster_rel = str(item.get("poster_rel") or "")
            try:
                if not poster_rel.endswith(".webp"):
                    # 旧条目只有 SVG 占位：首次发布时补一张真实点云海报
                    webp_rel = Path(poster_rel).with_suffix(".webp").as_posix()
                    if _render_ply_poster(first, _PROJECT / "models" / webp_rel,
                                          [float(v) for v in body.rotation],
                                          [float(v) for v in body.position], float(body.scale),
                                          body.camera):
                        item["poster_rel"] = webp_rel
                else:
                    _render_ply_poster(first, _PROJECT / "models" / poster_rel,
                                       [float(v) for v in body.rotation],
                                       [float(v) for v in body.position], float(body.scale),
                                       body.camera)
            except Exception:  # noqa: BLE001
                pass
            # 同镜头动画预览：作品墙悬停能直接看到逐帧运动（约 2s 循环）
            try:
                seq_rel = str(item.get("sequence_rel") or "")
                seq_path = _PROJECT / "models" / seq_rel
                if seq_path.is_file():
                    base = seq_path.parent
                    mf = json.loads(seq_path.read_text(encoding="utf-8"))
                    srcs = [base / f["asset"] for f in (mf.get("frames") or []) if (base / f["asset"]).is_file()]
                    preview_rel = Path(poster_rel).with_suffix(".preview.webp").as_posix()
                    if _render_sequence_preview(
                        srcs, _PROJECT / "models" / preview_rel,
                        [float(v) for v in body.rotation],
                        [float(v) for v in body.position], float(body.scale),
                        body.camera,
                    ):
                        item["preview_rel"] = preview_rel
            except Exception:  # noqa: BLE001
                pass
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
        removed = [x for x in cur.get("items", []) if x.get("id") == item_id]
        cur["items"] = [x for x in cur.get("items", []) if x.get("id") != item_id]
        if len(cur["items"]) == before:
            raise HTTPException(404, "not found")
        tmp = _INDEX.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(cur, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(_INDEX)
    if removed:
        rel = str(removed[0].get("preview_rel") or "")
        if rel:
            try:
                (_PROJECT / "models" / rel).unlink(missing_ok=True)
            except Exception:  # noqa: BLE001
                pass
    try:
        (_PREVIEWS / f"{item_id}.webp").unlink(missing_ok=True)
    except Exception:  # noqa: BLE001
        pass
    return {"ok": True}
