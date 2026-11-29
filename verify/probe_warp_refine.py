#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""P1-4 二次筛选：压制 45° 大视差下光流错配造成的波纹/涂抹伪影。

第一版（dis-lanczos-avg）在全画面截图里出现成片糊斑：重复菱形纹理让 DIS 匹配到
错误周期，LANCZOS4 又把错配放大成振铃。这里加入：
  - forward-backward 一致性置信（f01(x) 与 f10(x+f01) 应互为相反数）
  - 位移上限裁剪
  - 不可信区域**逐像素回退线性淡入**（宁可留双影，不造伪影）
  - 可选的位移缩放（推半程 → 推 0.3 程）

用法: .venv/Scripts/python.exe verify/probe_warp_refine.py --src "<素材根>" --pair 0 --time 0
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
from probe_pose_warp import high_freq, load_rgb, optic_flow  # noqa: E402
from probe_warp_strategies import FG_THRESHOLD, metrics, panel  # noqa: E402

OUT = Path(__file__).resolve().parents[1] / "verify" / "out" / "audit"


def warp(img: np.ndarray, flow: np.ndarray, scale: float, interp: int):
    h, w = img.shape[:2]
    gx, gy = np.meshgrid(np.arange(w, dtype=np.float32), np.arange(h, dtype=np.float32))
    mx, my = gx - scale * flow[..., 0], gy - scale * flow[..., 1]
    out = cv2.remap(img, mx, my, interp, borderMode=cv2.BORDER_CONSTANT, borderValue=0)
    valid = ((mx >= 0) & (mx < w - 1) & (my >= 0) & (my < h - 1)).astype(np.float32)[..., None]
    return out, valid, gx, gy


def confidence(f01: np.ndarray, f10: np.ndarray, gx, gy, max_shift: float, tol: float):
    f10_back = cv2.remap(f10, gx + f01[..., 0], gy + f01[..., 1], cv2.INTER_LINEAR,
                         borderMode=cv2.BORDER_CONSTANT, borderValue=0)
    fb_err = np.linalg.norm(f01 + f10_back, axis=2)
    mag = np.linalg.norm(f01, axis=2)
    c = (np.exp(-fb_err / tol) * (mag < max_shift)).astype(np.float32)
    return cv2.GaussianBlur(c, (0, 0), 2)[..., None], float(c.mean()), float(np.median(fb_err))


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", required=True)
    ap.add_argument("--pair", type=int, default=0)
    ap.add_argument("--time", type=int, default=0)
    a = ap.parse_args()

    src = Path(a.src)
    cams = sorted(p for p in (src / "images").iterdir() if p.is_dir())
    v0, v1 = a.pair % len(cams), (a.pair + 1) % len(cams)
    A = load_rgb(sorted(cams[v0].glob("*.png"))[a.time])
    B = load_rgb(sorted(cams[v1].glob("*.png"))[a.time])
    linear = 0.5 * A + 0.5 * B
    f01, f10 = optic_flow(A, B, 2), optic_flow(B, A, 2)

    configs = [
        ("linear", 0.5, cv2.INTER_LINEAR, False, 999, 99),
        ("v1-lanczos-avg", 0.5, cv2.INTER_LANCZOS4, False, 999, 99),
        ("fb-lanczos", 0.5, cv2.INTER_LANCZOS4, True, 40, 3.0),
        ("fb-linear", 0.5, cv2.INTER_LINEAR, True, 40, 3.0),
        ("fb-linear-s0.3", 0.3, cv2.INTER_LINEAR, True, 40, 3.0),
        ("fb-lanczos-s0.35", 0.35, cv2.INTER_LANCZOS4, True, 30, 2.0),
    ]
    results, tiles = [], []
    for name, scale, interp, use_fb, max_shift, tol in configs:
        if name == "linear":
            mid = linear
            conf, trusted, fb_err = 1.0, 1.0, 0.0
        else:
            wa, va, gx, gy = warp(A, f01, scale, interp)
            wb, vb, _, _ = warp(B, f10, scale, interp)
            denom = np.maximum(va + vb, 1e-6)
            warped = np.where(va + vb > 0, (wa * va + wb * vb) / denom, linear)
            if use_fb:
                conf, trusted, fb_err = confidence(f01, f10, gx, gy, max_shift, tol)
                conf = conf * (va > 0) * (vb > 0)
            else:
                conf, trusted, fb_err = 1.0, 1.0, 0.0
            mid = np.clip(warped * conf + linear * (1 - conf), 0, 1)
        m = metrics(name, mid, A, B)
        m["trusted_ratio"] = round(float(trusted), 4)
        m["fb_median_px"] = round(float(fb_err), 3)
        m["changed_vs_linear"] = round(float((np.abs(mid - linear).max(2) > 12 / 255).mean()), 4)
        results.append(m)
        tiles.append((f"{name} hf={m['hf_ratio']:.3f} fg={m['fg_ratio']:.3f}", mid))

    panel(tiles, OUT / "warp-refine.png")
    (OUT / "warp-refine.json").write_text(
        json.dumps({"pair": [v0, v1], "time": a.time, "configs": results}, ensure_ascii=False, indent=2),
        encoding="utf-8")
    for r in results:
        print(f"{r['strategy']:<22} hf={r['hf_ratio']:.4f} fg={r['fg_ratio']:.4f} "
              f"trusted={r['trusted_ratio']:.3f} fb={r['fb_median_px']:.2f}px")
    print("panel:", OUT / "warp-refine.png")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
