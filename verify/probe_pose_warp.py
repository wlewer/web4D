#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""P1-4 可行性探针：用相邻 45° 视角的稠密光流生成「中间视角」帧，
量化中点态高频（拉普拉斯）保留能否超过线性淡入的基线 0.9151。

这不是训练，纯 CPU 离线几何补偿。判据口径与 verify/audit_blend_math.py 一致：
    high_freq(blend) / mean(high_freq(v0), high_freq(v1))

用法::
    .venv/Scripts/python.exe verify/probe_pose_warp.py \
        --src "D:/BaiduNetdiskDownload/video/2026-11-15/手表" \
        --pair 0 --time 0 --out verify/out/audit/pose-warp-probe.png
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw


def high_freq(img: np.ndarray) -> float:
    g = img.mean(2)
    lap = (-4 * g + np.roll(g, 1, 0) + np.roll(g, -1, 0)
           + np.roll(g, 1, 1) + np.roll(g, -1, 1))[2:-2, 2:-2]
    return float(np.mean(np.abs(lap)))


def load_rgb(path: Path) -> np.ndarray:
    with Image.open(path) as im:
        return np.asarray(im.convert("RGB")).astype(np.float32) / 255.0


def optic_flow(a: np.ndarray, b: np.ndarray, preset: int) -> np.ndarray:
    """返回 a→b 的逐像素位移 (H,W,2)。"""
    ga = cv2.cvtColor((a * 255).astype(np.uint8), cv2.COLOR_RGB2GRAY)
    gb = cv2.cvtColor((b * 255).astype(np.uint8), cv2.COLOR_RGB2GRAY)
    if preset == 2 and hasattr(cv2, "DISOpticalFlow_create"):
        dis = cv2.DISOpticalFlow_create(cv2.DISOPTICAL_FLOW_PRESET_MEDIUM)
        return dis.calc(ga, gb, None)
    return cv2.calcOpticalFlowFarneback(ga, gb, None, 0.5, 3, 25, 3, 5, 1.2, 0)


def warp_half(img: np.ndarray, flow: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """把源帧按 0.5×flow 反向重采样到中间时刻/视角，返回图像与有效掩码。"""
    h, w = img.shape[:2]
    gx, gy = np.meshgrid(np.arange(w, dtype=np.float32), np.arange(h, dtype=np.float32))
    mx = gx - 0.5 * flow[..., 0]
    my = gy - 0.5 * flow[..., 1]
    out = cv2.remap(img, mx, my, cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=0)
    valid = ((mx >= 0) & (mx < w - 1) & (my >= 0) & (my < h - 1)).astype(np.float32)[..., None]
    return out, valid


def synthesize(a: np.ndarray, b: np.ndarray, mode: str, preset: int) -> dict:
    linear = 0.5 * a + 0.5 * b
    if mode == "linear":
        return {"linear": linear, "warped": linear, "flow01": None, "flow10": None}
    f01 = optic_flow(a, b, preset)
    f10 = optic_flow(b, a, preset)
    wa, va = warp_half(a, f01)
    wb, vb = warp_half(b, f10)
    denom = va + vb
    # 有效区域按两个 warp 平均；单侧越界时用另一侧顶上；两侧都越界用原线性值兜底
    both = np.where(denom > 0, (wa * va + wb * vb) / np.maximum(denom, 1e-6), linear)
    warped = np.clip(both, 0.0, 1.0)
    return {"linear": linear, "warped": warped, "flow01": f01, "flow10": f10}


def panel(items: list[tuple[str, np.ndarray]], path: Path) -> None:
    h, w = items[0][1].shape[:2]
    s = 640 / w
    tw, th = int(w * s), int(h * s)
    canvas = Image.new("RGB", (tw * len(items), th + 26), (14, 18, 28))
    d = ImageDraw.Draw(canvas)
    for i, (label, img) in enumerate(items):
        tile = Image.fromarray((np.clip(img, 0, 1) * 255).astype(np.uint8)).resize((tw, th))
        canvas.paste(tile, (i * tw, 26))
        d.text((i * tw + 8, 7), label, fill=(235, 240, 250))
    path.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(path)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", required=True)
    ap.add_argument("--pair", type=int, default=0, help="相邻视角对 (v, v+1)")
    ap.add_argument("--time", type=int, default=0)
    ap.add_argument("--preset", type=int, default=2, help="2=DIS, 1=Farneback")
    ap.add_argument("--out", default="verify/out/audit/pose-warp-probe.png")
    a = ap.parse_args()

    src = Path(a.src)
    cam_dirs = sorted(p for p in (src / "images").iterdir() if p.is_dir())
    v0, v1 = a.pair % len(cam_dirs), (a.pair + 1) % len(cam_dirs)
    p0 = sorted(cam_dirs[v0].glob("*.png"))[a.time]
    p1 = sorted(cam_dirs[v1].glob("*.png"))[a.time]
    A, B = load_rgb(p0), load_rgb(p1)

    base_hf = (high_freq(A) + high_freq(B)) / 2
    out: dict = {"pair": [v0, v1], "time": a.time, "base_high_freq": round(base_hf, 6)}
    res = synthesize(A, B, "warp", a.preset)
    lin, war = res["linear"], res["warped"]
    r_lin = high_freq(lin) / base_hf
    r_war = high_freq(war) / base_hf
    out["linear_high_freq_ratio"] = round(r_lin, 6)
    out["warped_high_freq_ratio"] = round(r_war, 6)
    out["gain"] = round(r_war - r_lin, 6)
    out["pass"] = bool(r_war > r_lin)
    out["flow_median_px"] = round(float(np.median(np.abs(res["flow01"]))), 3)

    # 阴性对照：把光流清零（等价于旧线性淡入）必须回到基线
    zero = synthesize(A, B, "linear", a.preset)
    out["negative_control_zero_flow_ratio"] = round(high_freq(zero["warped"]) / base_hf, 6)

    meta = json.loads((src / "metadata.json").read_text(encoding="utf-8"))
    cams = meta.get("rig", {}).get("cameras") or []
    out["azimuths_deg"] = [c.get("azimuth_deg") for c in cams]
    out["camera_model"] = meta.get("camera", {})

    panel([(f"linear hf={r_lin:.4f}", lin),
           (f"flow-warp hf={r_war:.4f}", war),
           ("diff x4", np.clip(np.abs(war - lin) * 4, 0, 1))],
          Path(a.out))
    Path(str(a.out) + ".json").write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(out, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
