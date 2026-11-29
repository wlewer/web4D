#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""P1-4 备选方案：用 COLMAP 已知位姿做**几何**重投影（不依赖图像匹配）。

动机：45° 大视差 + 表带重复菱形纹理让稠密光流的前后向一致性只剩 9.3%
（见 verify/probe_warp_refine.py），任何数据驱动 warp 都会产生波纹伪影。
几何 warp 的位移场由相机外参与假想深度平面解析给出，全场光滑、不会被纹理骗。

做法：中间相机（两机位位姿插值）→ 每像素射线与过 target 的平面求交 →
重投影回两个源相机取色 → 按有效掩码平均；越界/背面处回退线性淡入。
深度平面距离由 rig.radius_m 给出，并扫描 ±30% 选两源一致性最优值。

用法: .venv/Scripts/python.exe verify/probe_pose_geometry.py --src "<素材根>" --pair 0 --time 0
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parent))
from probe_pose_warp import high_freq, load_rgb  # noqa: E402
from probe_warp_strategies import metrics, panel  # noqa: E402

OUT = Path(__file__).resolve().parents[1] / "verify" / "out" / "audit"


def quat_to_R(q: np.ndarray) -> np.ndarray:
    w, x, y, z = q
    return np.array([
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
    ], dtype=np.float64)


def camera_of(cam: dict, K: np.ndarray) -> dict:
    R = quat_to_R(np.asarray(cam["quat_w2c"], float))
    t = np.asarray(cam["translation_w2c"], float)
    C = -R.T @ t
    forward = R.T @ np.array([0.0, 0.0, 1.0])
    return {"R": R, "C": C, "forward": forward, "quat": np.asarray(cam["quat_w2c"], float)}


def project_to_source(P: np.ndarray, src: dict, K: np.ndarray, h: int, w: int):
    rel = P - src["C"]
    p = (K @ (src["R"] @ rel.reshape(-1, 3).T)).T
    z = p[:, 2]
    u = np.where(np.abs(z) > 1e-6, p[:, 0] / np.where(np.abs(z) > 1e-6, z, 1), -1)
    v = np.where(np.abs(z) > 1e-6, p[:, 1] / np.where(np.abs(z) > 1e-6, z, 1), -1)
    return u.reshape(h, w).astype(np.float32), v.reshape(h, w).astype(np.float32), (z > 0).reshape(h, w)


def geometry_mid(A, B, cam0, cam1, K, depth_scale: float) -> tuple[np.ndarray, float]:
    h, w = A.shape[:2]
    c0, c1 = camera_of(cam0, K), camera_of(cam1, K)
    Cmid = (c0["C"] + c1["C"]) / 2
    q = (c0["quat"] + c1["quat"]) / 2
    Rmid = quat_to_R(q / np.linalg.norm(q))
    # 过两机位视线交汇处的深度平面：法向取中间光轴，距离按 rig.radius_m 扫描
    n = Rmid.T @ np.array([0.0, 0.0, 1.0])
    d0 = float(np.linalg.norm(c0["C"] - Cmid)) + float(np.linalg.norm(c0["forward"])) * 0  # 占位
    d0 = float(np.linalg.norm(np.asarray(cam0["position"], float) - np.asarray(cam0["target"], float)))
    d = d0 * depth_scale
    plane_pt = Cmid + n * d
    gx, gy = np.meshgrid(np.arange(w, dtype=np.float32), np.arange(h, dtype=np.float32))
    ones = np.ones_like(gx)
    Kinv = np.linalg.inv(K)
    dcam = Kinv @ np.stack([gx.ravel(), gy.ravel(), ones.ravel()], 0)
    dworld = (Rmid.T @ dcam).T.reshape(h, w, 3)
    denom = np.einsum("ijk,k->ij", dworld, n)
    t = (np.dot(n, plane_pt - Cmid)) / np.where(np.abs(denom) > 1e-8, denom, 1e-8)
    P = Cmid[None, None, :] + dworld * t[..., None]

    outs, valids = [], []
    for src in (c0, c1):
        u, v, front = project_to_source(P, src, K, h, w)
        valid = (front & (u >= 0) & (u < w - 1) & (v >= 0) & (v < h - 1)).astype(np.float32)
        outs.append((u, v))
        valids.append(valid)
    linear = 0.5 * A + 0.5 * B
    warped = np.zeros_like(A)
    total = valids[0] + valids[1]
    for (u, v), valid, img in zip(outs, valids, (A, B)):
        warped += cv2.remap(img, u, v, cv2.INTER_LINEAR,
                            borderMode=cv2.BORDER_CONSTANT, borderValue=0) * valid[..., None]
    warped = np.where(total[..., None] > 0, warped / np.maximum(total[..., None], 1e-6), linear)
    mid = np.clip(np.where(total[..., None] > 0, warped, linear), 0, 1)
    coverage = float((total > 0).mean())
    return mid, coverage


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", required=True)
    ap.add_argument("--pair", type=int, default=0)
    ap.add_argument("--time", type=int, default=0)
    a = ap.parse_args()

    src = Path(a.src)
    meta = json.loads((src / "metadata.json").read_text(encoding="utf-8"))
    cams = meta["rig"]["cameras"]
    cm = meta["camera"]
    fx, fy = cm["focal_length_px"]
    cx, cy = cm["principal_point_px"]
    K = np.array([[fx, 0, cx], [0, fy, cy], [0, 0, 1]], dtype=np.float64)

    dirs = sorted(p for p in (src / "images").iterdir() if p.is_dir())
    v0, v1 = a.pair % len(dirs), (a.pair + 1) % len(dirs)
    A = load_rgb(sorted(dirs[v0].glob("*.png"))[a.time])
    B = load_rgb(sorted(dirs[v1].glob("*.png"))[a.time])
    linear = 0.5 * A + 0.5 * B

    results = [metrics("linear", linear, A, B)]
    tiles = [("linear", linear)]
    for scale in (0.75, 1.0, 1.15, 1.3):
        mid, cov = geometry_mid(A, B, cams[v0], cams[v1], K, scale)
        m = metrics(f"pose-geo d×{scale:.2f}", mid, A, B)
        m["coverage"] = round(cov, 4)
        results.append(m)
        tiles.append((f"pose-geo d×{scale:.2f} hf={m['hf_ratio']:.3f}", mid))
    panel(tiles, OUT / "pose-geometry.png")
    (OUT / "pose-geometry.json").write_text(
        json.dumps({"pair": [v0, v1], "time": a.time, "camera_K": K.tolist(), "configs": results},
                   ensure_ascii=False, indent=2), encoding="utf-8")
    for r in results:
        print(f"{r['strategy']:<22} hf={r['hf_ratio']:.4f} fg={r['fg_ratio']:.4f} cov={r.get('coverage', 1)}")
    print("panel:", OUT / "pose-geometry.png")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
