#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""P1-4 离线视差补偿：8 机位帧矩阵 → 16 视角帧矩阵 + 完整 COLMAP 位姿契约。

不改产品代码、不做训练、纯 CPU。输入是 web3D orbit-capture 的多机位素材与
`import_multicam_dataset.py` 已产出的 8×30 JPEG 帧矩阵，输出是一个**新的**
`watch-multicam-posewarp` 资产（旧 8 视角资产原样保留，天然作为阴性对照）。

做法（策略筛选见 verify/probe_warp_strategies.py，dis-lanczos-avg 胜出）：
  - 偶数索引 2v      = 直接复制真实机位 v 的帧（字节一致，像素零损失）
  - 奇数索引 2v+1    = 由真实机位 v / v+1 的双向稠密光流（DIS）各推 0.5 位移，
                        用 LANCZOS4 反向重采样后按有效掩码平均，得到 22.5° 中间视角
  - 这样旧资产里「45° 线性淡入」的中点角度（22.5°）在新资产里**直接命中一张实像**，
    不再由两张错位半透明图叠加；相邻视角间隔从 45° 降到 22.5°，残余双影同步减半。

同时把导入阶段被丢弃的位姿接回来：
  - `view_details[].pose`  = 每个视角的 COLMAP 静态位姿（含 position / target / quat_w2c）
  - `view_details[].azimuth_deg` = 真实方位角（合成视角取中点，标 synthetic=true）
  - `poses.json`          = 8×30 逐帧 COLMAP 位姿（cameras_file 指向它）
  - `camera`              = PINHOLE 内参

用法::
    .venv/Scripts/python.exe tools/build_pose_warped_frames.py \
        --src "D:/BaiduNetdiskDownload/video/2026-11-15/手表" \
        --frames backend/storage/outputs/watch-multicam/frames \
        --out backend/storage/outputs/watch-multicam-posewarp \
        --register --api-base http://127.0.0.1:8001
"""
from __future__ import annotations

import argparse
import json
import shutil
import sys
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
MANIFEST_VERSION = "0.3"
FORMAT = "web4d-4dv"


def optic_flow(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    """a→b 的稠密位移；全分辨率 DIS medium，与策略筛选实验同口径。"""
    ga = cv2.cvtColor((a * 255).astype(np.uint8), cv2.COLOR_RGB2GRAY)
    gb = cv2.cvtColor((b * 255).astype(np.uint8), cv2.COLOR_RGB2GRAY)
    if hasattr(cv2, "DISOpticalFlow_create"):
        return cv2.DISOpticalFlow_create(cv2.DISOPTICAL_FLOW_PRESET_MEDIUM).calc(ga, gb, None)
    return cv2.calcOpticalFlowFarneback(ga, gb, None, 0.5, 3, 25, 3, 5, 1.2, 0)


def warp_half(img: np.ndarray, flow: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    h, w = img.shape[:2]
    gx, gy = np.meshgrid(np.arange(w, dtype=np.float32), np.arange(h, dtype=np.float32))
    mx, my = gx - 0.5 * flow[..., 0], gy - 0.5 * flow[..., 1]
    out = cv2.remap(img, mx, my, cv2.INTER_LANCZOS4,
                    borderMode=cv2.BORDER_CONSTANT, borderValue=0)
    valid = ((mx >= 0) & (mx < w - 1) & (my >= 0) & (my < h - 1)).astype(np.float32)[..., None]
    return out, valid


def synthesize(a: np.ndarray, b: np.ndarray) -> tuple[np.ndarray, dict]:
    """双向 warp 各推半程 → 平均；越界处用线性淡入兜底。"""
    linear = 0.5 * a + 0.5 * b
    f01, f10 = optic_flow(a, b), optic_flow(b, a)
    wa, va = warp_half(a, f01)
    wb, vb = warp_half(b, f10)
    denom = np.maximum(va + vb, 1e-6)
    mid = np.where(va + vb > 0, (wa * va + wb * vb) / denom, linear)
    info = {
        "flow_median_px": round(float(np.median(np.abs(f01))), 3),
        "flow_p95_px": round(float(np.percentile(np.abs(f01), 95)), 3),
    }
    return np.clip(mid, 0, 1), info


def load_frame(path: Path) -> np.ndarray:
    with Image.open(path) as im:
        return np.asarray(im.convert("RGB")).astype(np.float32) / 255.0


def parse_poses(src: Path, views: int, time_steps: int) -> dict:
    """逐帧 COLMAP 位姿：poses/cam_XX.txt（timestamp tx ty tz qw qx qy qz）。"""
    frames: dict[str, dict] = {}
    for v in range(views):
        p = src / "poses" / f"cam_{v:02d}.txt"
        if not p.is_file():
            continue
        rows = [line.split() for line in p.read_text(encoding="utf-8").splitlines()
                if line.strip() and not line.lstrip().startswith("#")]
        for t, row in enumerate(rows[:time_steps]):
            if len(row) < 8:
                continue
            frames[f"{v}:{t}"] = {
                "time_sec": float(row[0]),
                "translation_w2c": [float(x) for x in row[1:4]],
                "quat_w2c": [float(x) for x in row[4:8]],
            }
    return {
        "format": "web4d-4dv-poses-v0.1",
        "source": "web3D orbit-capture / poses/cam_XX.txt (COLMAP w2c)",
        "views": views,
        "time_steps": time_steps,
        "frames": frames,
    }


def build_view_details(meta: dict, views: int) -> list[dict]:
    rig = meta.get("rig", {})
    cams = rig.get("cameras") or []
    if len(cams) != views:
        raise SystemExit(f"metadata rig.cameras 有 {len(cams)} 项，素材是 {views} 机位")
    out: list[dict] = []
    for v, c in enumerate(cams):
        out.append({
            "id": c.get("id", f"cam_{v:02d}"),
            "azimuth_deg": float(c.get("azimuth_deg", v * 360 / views)),
            "azimuth": float(c.get("azimuth_deg", v * 360 / views)),
            "elevation_deg": float(c.get("elevation_deg", 0)),
            "synthetic": False,
            "pose": {
                "position": c.get("position"),
                "target": c.get("target"),
                "quat_w2c": c.get("quat_w2c"),
                "translation_w2c": c.get("translation_w2c"),
                "radius_m": rig.get("radius_m"),
            },
        })
        nxt = cams[(v + 1) % views]
        az1 = float(nxt.get("azimuth_deg", (v + 1) * 360 / views))
        if az1 <= out[-1]["azimuth_deg"]:
            az1 += 360.0  # 环形末段 315° → 360°
        mid_az = (out[-1]["azimuth_deg"] + az1) / 2
        p0, p1 = np.asarray(c.get("position"), float), np.asarray(nxt.get("position"), float)
        q0, q1 = np.asarray(c.get("quat_w2c"), float), np.asarray(nxt.get("quat_w2c"), float)
        qmid = (q0 + q1) / 2
        qmid = qmid / np.linalg.norm(qmid)
        out.append({
            "id": f"warp_{v:02d}_{(v + 1) % views:02d}",
            "azimuth_deg": mid_az % 360,
            "azimuth": mid_az % 360,
            "elevation_deg": float(c.get("elevation_deg", 0)),
            "synthetic": True,
            "pose": {
                "position": ((p0 + p1) / 2).round(6).tolist(),
                "target": c.get("target"),
                "quat_w2c": qmid.round(8).tolist(),
                "translation_w2c": None,
                "interpolated_from": [c.get("id"), nxt.get("id")],
            },
        })
    return out


def register(base: str, name: str, manifest_path: str) -> None:
    with urllib.request.urlopen(base + "/health", timeout=10) as r:
        health = json.loads(r.read().decode("utf-8"))
    if health.get("service") != "web4d":
        raise SystemExit(f"拒绝注册：{base} 不是 web4D 后端")
    with urllib.request.urlopen(base + "/api/v1/projects", timeout=10) as r:
        projects = json.loads(r.read().decode("utf-8"))
    projects = projects.get("items", projects) if isinstance(projects, dict) else projects
    project = next((p for p in projects if "手表" in str(p.get("name", ""))), None)
    if project is None:
        raise SystemExit("找不到手表项目，请先运行 import_multicam_dataset.py --register")
    pid = project["id"]
    with urllib.request.urlopen(base + f"/api/v1/assets?project_id={pid}", timeout=10) as r:
        assets = json.loads(r.read().decode("utf-8"))
    assets = assets.get("items", assets) if isinstance(assets, dict) else assets
    payload = {
        "project_id": pid, "name": name,
        "kind": "video_matrix", "manifest_path": manifest_path,
    }
    old = next((a for a in assets if a.get("name") == name), None)
    if old:
        req = urllib.request.Request(base + f"/api/v1/assets/{old['id']}",
                                     data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
                                     headers={"Content-Type": "application/json"}, method="PUT")
        label = f"更新资产 {old['id']}"
    else:
        req = urllib.request.Request(base + "/api/v1/assets",
                                     data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
                                     headers={"Content-Type": "application/json"}, method="POST")
        label = "新建资产"
    with urllib.request.urlopen(req, timeout=15) as r:
        created = json.loads(r.read().decode("utf-8"))
    print(f"[register] {label} {created['id']} · project {pid}")


def attach_main(src: Path, main_dir: Path) -> None:
    """把完整 COLMAP 位姿回灌到**主资产**（8 视角），不生成任何合成帧。

    P1-4 的最终落地形态：16 视角光流/几何 warp 实验在 45° 稀疏采集上被否决
    （见 verify/probe_warp_refine.py 的 fb 一致性 9.3%、verify/probe_pose_geometry.py
    的撕裂截图），但「位姿被丢弃」这个能力缺口仍然要补：view_details / 逐帧位姿 /
    内参全部接进 manifest，播放器按真实方位角插值，将来更密采集或真 4DGS 可直接消费。
    """
    meta = json.loads((src / "metadata.json").read_text(encoding="utf-8"))
    old_path = main_dir / "manifest.json"
    m = json.loads(old_path.read_text(encoding="utf-8"))
    views = int(m["views"])
    time_steps = int(m["time_steps"])
    if views * 2 == len(build_view_details(meta, views)):
        poses = parse_poses(src, views, time_steps)
        (main_dir / "poses.json").write_text(json.dumps(poses, ensure_ascii=False), encoding="utf-8")
        m["version"] = MANIFEST_VERSION
        m["view_details"] = build_view_details(meta, views)[::2]  # 只要真实机位
        m["cameras_file"] = "poses.json"
        m["camera"] = meta.get("camera")
        m.setdefault("dataset", {})["pose_warp"] = {
            "enabled": False,
            "reason": "8 机位每 45°，光流前后向一致性仅 9.3%、位姿平面重投影撕裂；"
                      "2D 插值无法恢复遮挡，强行合成会引入波纹/涂抹伪影（见 verify/out/audit/）。",
            "experimental_asset": "watch-multicam-posewarp（已否决，仅作证据保留）",
            "future": "更密采集（≤15°）或真 4DGS 训练；本项目暂不做训练。",
        }
        m["dataset"]["rendering"] = "8-view × time frames matrix / azimuth-interpolated viewBlend / sigmoid view weight"
        old_path.write_text(json.dumps(m, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"[attach] {old_path} → v{MANIFEST_VERSION} · view_details={len(m['view_details'])}"
              f" · poses.json {len(poses['frames'])} 条")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", required=True, help="web3D orbit-capture 素材根目录")
    ap.add_argument("--frames", default="", help="8 视角 JPEG 帧目录，默认 backend/storage/outputs/watch-multicam/frames")
    ap.add_argument("--out", default="", help="输出目录，默认 backend/storage/outputs/watch-multicam-posewarp")
    ap.add_argument("--quality", type=int, default=90)
    ap.add_argument("--register", action="store_true")
    ap.add_argument("--api-base", default="http://127.0.0.1:8001")
    ap.add_argument("--attach-main", action="store_true",
                    help="只把位姿契约回灌到 8 视角主资产，不生成合成帧（推荐）")
    ap.add_argument("--main-dir", default="", help="主资产目录，默认 backend/storage/outputs/watch-multicam")
    a = ap.parse_args()

    src = Path(a.src)
    if a.attach_main:
        main_dir = Path(a.main_dir) if a.main_dir else ROOT / "backend/storage/outputs/watch-multicam"
        attach_main(src, main_dir)
        return 0
    frames_in = Path(a.frames) if a.frames else ROOT / "backend/storage/outputs/watch-multicam/frames"
    out_dir = Path(a.out) if a.out else ROOT / "backend/storage/outputs/watch-multicam-posewarp"
    out_frames = out_dir / "frames"
    out_frames.mkdir(parents=True, exist_ok=True)

    meta = json.loads((src / "metadata.json").read_text(encoding="utf-8"))
    cam_dirs = sorted(p for p in (src / "images").iterdir() if p.is_dir())
    views = len(cam_dirs)
    time_steps = len(list(cam_dirs[0].glob("*.png")))
    old_manifest = json.loads((frames_in.parent / "manifest.json").read_text(encoding="utf-8"))
    fps = int(old_manifest.get("fps", 15))
    duration = float(old_manifest.get("duration_sec", time_steps / fps))
    print(f"[scan] {views} 机位 × {time_steps} 时刻 → {views * 2} 视角 · {fps}fps · {duration}s")

    index: list[list[str]] = [[] for _ in range(views * 2)]
    flow_stats: list[dict] = []
    t0 = time.time()
    for t in range(time_steps):
        src_imgs = [frames_in / f"v{v:03d}_t{t:03d}.jpg" for v in range(views)]
        if any(not p.is_file() for p in src_imgs):
            raise SystemExit(f"缺少时刻 {t} 的源帧，请先运行 import_multicam_dataset.py")
        for v in range(views):
            real_rel = f"frames/v{2 * v:03d}_t{t:03d}.jpg"
            shutil.copyfile(src_imgs[v], out_frames / f"v{2 * v:03d}_t{t:03d}.jpg")
            index[2 * v].append(real_rel)
        for v in range(views):
            A = load_frame(src_imgs[v])
            B = load_frame(src_imgs[(v + 1) % views])
            mid, info = synthesize(A, B)
            rel = f"frames/v{2 * v + 1:03d}_t{t:03d}.jpg"
            Image.fromarray((mid * 255).round().clip(0, 255).astype(np.uint8)).save(
                out_frames / f"v{2 * v + 1:03d}_t{t:03d}.jpg", quality=a.quality, optimize=True)
            index[2 * v + 1].append(rel)
            if t == 0:
                flow_stats.append({"pair": [v, (v + 1) % views], **info})
        if (t + 1) % 10 == 0:
            print(f"[warp] {t + 1}/{time_steps} 时刻 · {time.time() - t0:.1f}s", flush=True)

    poses = parse_poses(src, views, time_steps)
    (out_dir / "poses.json").write_text(json.dumps(poses, ensure_ascii=False), encoding="utf-8")
    view_details = build_view_details(meta, views)
    manifest = {
        "format": FORMAT,
        "version": MANIFEST_VERSION,
        "project_id": out_dir.name,
        "run_id": "pose-warp-16view",
        "trajectory": "ring-static-posewarp",
        "radius": float(meta.get("rig", {}).get("radius_m") or 0),
        "height": float((meta.get("rig", {}).get("cameras") or [{}])[0].get("elevation_deg") or 0),
        "source_asset": f"{meta.get('modelUrl', 'multicam')} (web3D orbit-capture, pose-warped)",
        "views": views * 2,
        "time_steps": time_steps,
        "fps": fps,
        "duration_sec": duration,
        "created_at": datetime.now(timezone.utc).isoformat(),
        "index": index,
        "view_details": view_details,
        "cameras_file": "poses.json",
        "camera": meta.get("camera"),
        "dataset": {
            "generator": meta.get("generator"),
            "sync": meta.get("rig", {}).get("sync"),
            "camera_model": meta.get("camera", {}).get("colmap_model"),
            "focal_length_px": meta.get("camera", {}).get("focal_length_px"),
            "principal_point_px": meta.get("camera", {}).get("principal_point_px"),
            "pose_warp": {
                "enabled": True,
                "method": "DISOpticalFlow bidirectional 0.5 + LANCZOS4 remap + validity-average",
                "source_views": views,
                "output_views": views * 2,
                "angular_step_deg": 360 / (views * 2),
                "synthetic_are_odd_indices": True,
                "flow_stats_t0": flow_stats,
                "caveat": "光流无法恢复遮挡与大视差；合成帧是近似中间视角，不是几何精确重投影。"
                          "要完全消除 45° 视差需更密采集或真 4DGS 训练（本项目暂不做）。",
            },
            "rendering": "pose-aware 16-view × time frames matrix / azimuth-interpolated viewBlend",
        },
    }
    (out_dir / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")

    total_mb = sum(p.stat().st_size for p in out_frames.glob("*.jpg")) / 1e6
    print(f"[write] {out_dir / 'manifest.json'} · {len(list(out_frames.glob('*.jpg')))} 帧 · {total_mb:.1f} MB"
          f" · {time.time() - t0:.1f}s")
    print(f"[pose] view_details={len(view_details)} (含 {sum(1 for d in view_details if d['synthetic'])} 个合成位姿)"
          f" · poses.json {len(poses['frames'])} 条逐帧位姿")

    if a.register:
        register(a.api_base, "手表 16视角×30时刻（P1-4 位姿视差补偿）",
                 f"/outputs/{out_dir.name}/manifest.json")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
