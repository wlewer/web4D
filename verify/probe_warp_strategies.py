#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""P1-4 策略筛选：在真实 45° 相邻视角上比较多种「中间视角」合成法。

判据是互补的两条，不能只看一条：
  hf_ratio   —— 拉普拉斯高频 / 两源帧均值，防止 warp 把画面抹糊（越高越好）
  fg_ratio   —— 前景面积 / 两源帧均值，双影会让主体「膨胀」>1（越接近 1 越像单一实像）

朴素双向光流 remap 的失败（`probe_pose_warp.py` 实测 hf 0.9431→0.7127）是本脚本的
基线反例：两次双线性重采样 = 两次低通。这里筛选能同时守住两条判据的策略。

用法::
    .venv/Scripts/python.exe verify/probe_warp_strategies.py \
        --src "D:/BaiduNetdiskDownload/video/2026-11-15/手表" --pair 0 --time 0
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

OUT = Path(__file__).resolve().parents[1] / "verify" / "out" / "audit"
FG_THRESHOLD = 12.0 / 255.0


def warp_half(img: np.ndarray, flow: np.ndarray, interp: int) -> tuple[np.ndarray, np.ndarray]:
    h, w = img.shape[:2]
    gx, gy = np.meshgrid(np.arange(w, dtype=np.float32), np.arange(h, dtype=np.float32))
    mx = gx - 0.5 * flow[..., 0]
    my = gy - 0.5 * flow[..., 1]
    out = cv2.remap(img, mx, my, interp, borderMode=cv2.BORDER_CONSTANT, borderValue=0)
    valid = ((mx >= 0) & (mx < w - 1) & (my >= 0) & (my < h - 1)).astype(np.float32)[..., None]
    return out, valid


def blend_pair(wa, va, wb, vb, linear, mode: str, fg: np.ndarray, cons: np.ndarray):
    denom = np.maximum(va + vb, 1e-6)
    avg = np.where(va + vb > 0, (wa * va + wb * vb) / denom, linear)
    if mode == "avg":
        return avg
    if mode == "fg":
        # 纯黑背景无结构可对齐，warp 只会引入噪声；背景保持线性淡入
        alpha = np.clip(fg * 1.0, 0, 1)
        return avg * alpha + linear * (1 - alpha)
    if mode == "choose":
        # 前后向一致性高的那一侧更可信，做软择一而非平均（避免双份半透明结构）
        w = np.clip(0.5 + 3.0 * cons, 0, 1)
        return avg * (1 - w) + wa * w * 0.5 + wb * w * 0.5
    raise ValueError(mode)


def foreground(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    m = np.maximum(a.max(2), b.max(2)) > FG_THRESHOLD
    m = cv2.dilate(m.astype(np.uint8), np.ones((9, 9), np.uint8), iterations=1).astype(np.float32)
    return cv2.GaussianBlur(m, (0, 0), 3)[..., None]


def metrics(name: str, mid: np.ndarray, a: np.ndarray, b: np.ndarray) -> dict:
    base_hf = (high_freq(a) + high_freq(b)) / 2
    base_fg = (float((a.max(2) > FG_THRESHOLD).mean()) + float((b.max(2) > FG_THRESHOLD).mean())) / 2
    return {
        "strategy": name,
        "hf_ratio": round(high_freq(mid) / base_hf, 6),
        "fg_ratio": round(float((mid.max(2) > FG_THRESHOLD).mean()) / max(base_fg, 1e-6), 6),
    }


def panel(items: list[tuple[str, np.ndarray]], path: Path) -> None:
    h, w = items[0][1].shape[:2]
    s = 480 / w
    tw, th = int(w * s), int(h * s)
    cols = 3
    rows = (len(items) + cols - 1) // cols
    canvas = Image.new("RGB", (tw * cols, (th + 24) * rows), (14, 18, 28))
    d = ImageDraw.Draw(canvas)
    for i, (label, img) in enumerate(items):
        x, y = (i % cols) * tw, (i // cols) * (th + 24)
        tile = Image.fromarray((np.clip(img, 0, 1) * 255).astype(np.uint8)).resize((tw, th))
        canvas.paste(tile, (x, y + 24))
        d.text((x + 6, y + 6), label, fill=(235, 240, 250))
    path.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(path)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", required=True)
    ap.add_argument("--pair", type=int, default=0)
    ap.add_argument("--time", type=int, default=0)
    a = ap.parse_args()

    src = Path(a.src)
    cam_dirs = sorted(p for p in (src / "images").iterdir() if p.is_dir())
    v0, v1 = a.pair % len(cam_dirs), (a.pair + 1) % len(cam_dirs)
    A = load_rgb(sorted(cam_dirs[v0].glob("*.png"))[a.time])
    B = load_rgb(sorted(cam_dirs[v1].glob("*.png"))[a.time])
    linear = 0.5 * A + 0.5 * B
    fg = foreground(A, B)

    results = [metrics("linear (baseline)", linear, A, B)]
    tiles: list[tuple[str, np.ndarray]] = [("linear", linear)]

    def run(label: str, preset: int, interp: int, mode: str) -> None:
        f01, f10 = optic_flow(A, B, preset), optic_flow(B, A, preset)
        wa, va = warp_half(A, f01, interp)
        wb, vb = warp_half(B, f10, interp)
        # 前后向一致性：flow01 与反向 flow10 在对应位置的和应接近 0
        cons = np.exp(-np.abs(f01 + f10).mean(2, keepdims=True) / 4.0).astype(np.float32)
        mid = np.clip(blend_pair(wa, va, wb, vb, linear, mode, fg, cons), 0, 1)
        results.append(metrics(label, mid, A, B))
        tiles.append((label, mid))

    run("dis-linear-avg", 2, cv2.INTER_LINEAR, "avg")
    run("dis-lanczos-avg", 2, cv2.INTER_LANCZOS4, "avg")
    run("dis-lanczos-fg", 2, cv2.INTER_LANCZOS4, "fg")
    run("dis-lanczos-choose", 2, cv2.INTER_LANCZOS4, "choose")
    run("farneback-lanczos-fg", 1, cv2.INTER_LANCZOS4, "fg")
    # 单次重采样：只把 B 推到中间，A 作为已对齐参考（少一次低通）
    f10 = optic_flow(B, A, 2)
    wb, vb = warp_half(B, f10, cv2.INTER_LANCZOS4)
    single = np.clip(np.where(vb > 0, 0.35 * A + 0.65 * wb, linear), 0, 1)
    results.append(metrics("dis-single-lanczos", single, A, B))
    tiles.append(("dis-single-lanczos", single))

    payload = {
        "pair": [v0, v1], "time": a.time,
        "criteria": "hf_ratio 防糊（越高越好）；fg_ratio 防双影膨胀（越接近 1 越好）",
        "baseline": results[0],
        "strategies": results,
        "panel": str(OUT / "warp-strategies.png"),
    }
    panel(tiles, OUT / "warp-strategies.png")
    (OUT / "warp-strategies.json").write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    for r in results:
        print(f"{r['strategy']:<24} hf={r['hf_ratio']:.4f}  fg={r['fg_ratio']:.4f}")
    print("panel:", OUT / "warp-strategies.png")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
