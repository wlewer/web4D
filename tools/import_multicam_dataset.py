#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""web3D 多机位 4D 采集数据集 → web4D `.4dv` frames manifest（零训练直达 Player）。

输入契约（web3D orbit-capture 导出的「训练前素材」）::

    images/cam_XX/0MMMM.png   N 机位 × M 时刻，严格同步
    times.txt                 时刻表（秒）
    metadata.json             rig / camera / 逐帧元数据
    sparse/0/                 已知位姿 COLMAP（cameras.txt / images.txt / points3D.txt）
    poses/cam_XX.txt          逐帧 world→camera 位姿

输出（web4D Player「加载生成素材」直接消费）::

    <out>/frames/vNNN_tTTT.jpg
    <out>/manifest.json       format=web4d-4dv v0.2（与 adapter._build_manifest 同契约）

为什么不用训练：8 机位 × 30 时刻本身就是 view×time 帧矩阵，Player 用 viewBlend
做视角轴 + 时间轴交叉淡入，立刻得到 (view, time) 双轴拖拽。代价是只有 8 个离散
视角、不是真 6DoF；真自由视角需要 4DGS 训练（FreeTimeGS → .ftgs.ply → .4dgs → ONNX）。

本脚本只读源目录，不改源素材，不改训练链路。

用法::

    .venv/Scripts/python.exe tools/import_multicam_dataset.py \
        --src "D:/BaiduNetdiskDownload/video/2026-11-15/手表" \
        --project-id watch-multicam --register
"""

from __future__ import annotations

import argparse
import json
import sys
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
from PIL import Image

MANIFEST_VERSION = "0.2"
FORMAT = "web4d-4dv"


def _load_source(src: Path) -> dict:
    meta_path = src / "metadata.json"
    if not meta_path.is_file():
        raise SystemExit(f"缺少 metadata.json：{src}")
    meta = json.loads(meta_path.read_text(encoding="utf-8"))

    cam_dirs = sorted(p for p in (src / "images").iterdir() if p.is_dir())
    if not cam_dirs:
        raise SystemExit(f"images/ 下没有机位目录：{src}")
    frames_per_cam = [sorted(p.glob("*.png")) for p in cam_dirs]
    counts = {len(f) for f in frames_per_cam}
    if len(counts) != 1:
        raise SystemExit(f"各机位帧数不一致：{[len(f) for f in frames_per_cam]}")
    views, time_steps = len(cam_dirs), counts.pop()

    times = [float(line) for line in (src / "times.txt").read_text(encoding="utf-8").splitlines()
             if line.strip() and not line.lstrip().startswith("#")]
    if len(times) != time_steps:
        raise SystemExit(f"times.txt 有 {len(times)} 行，但每机位有 {time_steps} 帧")

    fps = int(meta.get("timeline_fps") or 15)
    duration = float(meta.get("rig", {}).get("duration_sec") or time_steps / fps)
    return {
        "meta": meta,
        "cam_dirs": cam_dirs,
        "frames": frames_per_cam,
        "views": views,
        "time_steps": time_steps,
        "fps": fps,
        "duration": duration,
        "times": times,
        "radius": float(meta.get("rig", {}).get("radius_m") or 0),
        "elevation": float((meta.get("rig", {}).get("cameras") or [{}])[0].get("elevation_deg") or 0),
    }


def _auto_crop_box(frames: list[list[Path]], grow: float = 1.35, threshold: int = 12) -> tuple[int, int, int, int]:
    """所有帧共享一个裁剪框，保证视角轴混合时画幅严格对齐。

    不能用「所有帧前景的并集 bbox」：多机位下离群帧会把框撑回全画幅（实测
    8×30 手表素材并集 = [11,13,1267,720]，等于没裁）。改用逐帧 bbox 的
    **中位数中心 + 中位数尺寸 × grow**，对离群帧稳健。
    """
    boxes: list[tuple[int, int, int, int]] = []
    first_size = None
    for cam_frames in frames:
        for p in cam_frames:
            with Image.open(p) as im:
                rgb = np.asarray(im.convert("RGB"))
            if first_size is None:
                first_size = (rgb.shape[1], rgb.shape[0])
            mask = rgb.max(2) > threshold
            if not mask.any():
                continue
            ys, xs = np.where(mask)
            boxes.append((int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())))
    if not boxes or first_size is None:
        raise SystemExit("所有帧都是纯黑，无法自动裁剪")
    w, h = first_size
    arr = np.asarray(boxes, dtype=np.float64)
    bw, bh = float(np.median(arr[:, 2] - arr[:, 0])), float(np.median(arr[:, 3] - arr[:, 1]))
    cx, cy = float(np.median((arr[:, 0] + arr[:, 2]) / 2)), float(np.median((arr[:, 1] + arr[:, 3]) / 2))
    bw, bh = bw * grow, bh * grow
    target_ratio = 16 / 9
    if bw / bh > target_ratio:
        bh = bw / target_ratio
    else:
        bw = bh * target_ratio
    bw, bh = min(bw, w), min(bh, h)
    # 统一成 16:9 后仍可能被画幅限制，二次校正
    if bw / bh > target_ratio:
        bh = bw / target_ratio
    else:
        bw = bh * target_ratio
    x0 = int(np.clip(cx - bw / 2, 0, w - bw))
    y0 = int(np.clip(cy - bh / 2, 0, h - bh))
    return x0, y0, x0 + int(bw), y0 + int(bh)


def _convert(src: dict, out_dir: Path, quality: int, crop: bool) -> dict:
    frames_dir = out_dir / "frames"
    frames_dir.mkdir(parents=True, exist_ok=True)
    box = _auto_crop_box(src["frames"]) if crop else None
    index: list[list[str]] = []
    for v, cam_frames in enumerate(src["frames"]):
        row = []
        for t, p in enumerate(cam_frames):
            rel = f"frames/v{v:03d}_t{t:03d}.jpg"
            with Image.open(p) as im:
                rgb = im.convert("RGB")
                if box:
                    rgb = rgb.crop(box)
                rgb.save(frames_dir / f"v{v:03d}_t{t:03d}.jpg", quality=quality, optimize=True)
            row.append(rel)
        index.append(row)

    manifest = {
        "format": FORMAT,
        "version": MANIFEST_VERSION,
        "project_id": out_dir.name,
        "run_id": "multicam-import",
        "trajectory": "ring-static",
        "radius": src["radius"],
        "height": src["elevation"],
        "source_asset": f"{src['meta'].get('modelUrl', 'multicam')} (web3D orbit-capture)",
        "views": src["views"],
        "time_steps": src["time_steps"],
        "fps": src["fps"],
        "duration_sec": src["duration"],
        "created_at": datetime.now(timezone.utc).isoformat(),
        "index": index,
        # 附加溯源字段：Player 只校验 views/time_steps/index，多余字段忽略
        "dataset": {
            "generator": src["meta"].get("generator"),
            "motion_source": src["meta"].get("motion_source"),
            "sync": src["meta"].get("rig", {}).get("sync"),
            "times_sec": src["times"],
            "camera_model": src["meta"].get("camera", {}).get("colmap_model"),
            "focal_length_px": src["meta"].get("camera", {}).get("focal_length_px"),
            "crop_box": list(box) if box else None,
            "rendering": "view×time frames matrix / viewBlend interpolation / no 4DGS training",
        },
    }
    (out_dir / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    return manifest


def _api(base: str, method: str, path: str, payload: dict | None = None):
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(
        base + path, data=data, method=method,
        headers={"Content-Type": "application/json"} if data else {},
    )
    with urllib.request.urlopen(req, timeout=15) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _items(payload) -> list[dict]:
    if isinstance(payload, list):
        return payload
    for key in ("items", "data", "results", "rows"):
        if isinstance(payload, dict) and isinstance(payload.get(key), list):
            return payload[key]
    raise SystemExit(f"无法解析列表响应：{str(payload)[:200]}")


def _register(base: str, project_id: str, name: str, manifest_path: str) -> dict:
    # 防串项目：:8000 常被同机的 web3D 后端占用，误注册会污染另一个项目的数据库。
    try:
        health = _api(base, "GET", "/health")
    except (urllib.error.URLError, urllib.error.HTTPError) as exc:
        raise SystemExit(f"后端不可达：{base}（{exc}）")
    if health.get("service") != "web4d":
        raise SystemExit(f"拒绝注册：{base} 不是 web4D 后端（/health={health}），"
                        f"请用 --api-base 指向 web4D 端口")
    projects = _items(_api(base, "GET", "/api/v1/projects"))
    project = next((p for p in projects if p.get("id") == project_id or p.get("name") == name), None)
    if project is None:
        project = _api(base, "POST", "/api/v1/projects", {
            "name": name,
            "description": "web3D orbit-capture 多机位采集素材导入（8 机位 × 30 时刻，零训练帧矩阵）",
            "rig_config": {"layout": "ring-static", "views": 8, "moments": 30, "sync": "virtual"},
        })
        print(f"[register] 新建项目 {project['id']}")
    else:
        print(f"[register] 复用项目 {project['id']}")
    pid = project["id"]

    assets = _items(_api(base, "GET", f"/api/v1/assets?project_id={pid}"))
    asset_name = "手表 8视角×30时刻（零训练帧矩阵）"
    asset = next((a for a in assets if a.get("name") == asset_name), None)
    # kind 必须是 video_matrix：Player.tsx 的资产下拉按 kind === "video_matrix" 过滤，
    # 与 manifest 的 render_mode（frames / video-matrix）是两件事，不要混淆。
    if asset is None:
        asset = _api(base, "POST", "/api/v1/assets", {
            "project_id": pid, "name": asset_name,
            "kind": "video_matrix", "manifest_path": manifest_path,
        })
        print(f"[register] 新建资产 {asset['id']}")
    else:
        asset = _api(base, "PUT", f"/api/v1/assets/{asset['id']}",
                     {"manifest_path": manifest_path, "kind": "video_matrix"})
        print(f"[register] 更新资产 {asset['id']}")
    return {"project": project, "asset": asset}


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description="多机位 4D 采集数据集 → web4D .4dv 帧矩阵")
    ap.add_argument("--src", required=True, help="数据集根目录（含 images/ metadata.json times.txt）")
    ap.add_argument("--project-id", default="watch-multicam", help="输出目录名 / 项目标识")
    ap.add_argument("--out", default="", help="输出目录，默认 backend/storage/outputs/<project-id>")
    ap.add_argument("--quality", type=int, default=90, help="JPEG 质量")
    ap.add_argument("--auto-crop", action="store_true",
                    help="按前景统一裁剪（默认关闭：原画幅与 COLMAP 相机内参严格对应，裁剪会破坏投影一致性）")
    ap.add_argument("--register", action="store_true", help="经后端 API 注册项目与资产")
    # 端口红线：默认只指 web4D 自有后端 8001；8000 是同机 web3D 的，
    # 指过去会把多机位资产注册进别的项目的库里。
    ap.add_argument("--api-base", default="http://127.0.0.1:8001")
    a = ap.parse_args(argv)

    src_path = Path(a.src)
    out_dir = Path(a.out) if a.out else Path(__file__).resolve().parents[1] / "backend" / "storage" / "outputs" / a.project_id
    src = _load_source(src_path)
    print(f"[scan] {src['views']} 机位 × {src['time_steps']} 时刻 = {src['views'] * src['time_steps']} 帧"
          f" · {src['fps']}fps · {src['duration']}s · radius={src['radius']:.2f}m · elev={src['elevation']}°")

    manifest = _convert(src, out_dir, a.quality, a.auto_crop)
    total_mb = sum(p.stat().st_size for p in (out_dir / "frames").glob("*.jpg")) / 1e6
    print(f"[write] {out_dir / 'manifest.json'} · {total_mb:.1f} MB JPEG"
          f" · crop={manifest['dataset']['crop_box']}")

    if a.register:
        manifest_path = f"/outputs/{a.project_id}/manifest.json"
        _register(a.api_base, a.project_id, "手表·多机位4D采集（8×30）", manifest_path)
        print(f"[done] Player → 项目「手表·多机位4D采集（8×30）」→ 资产下拉 → 加载生成素材")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
