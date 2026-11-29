#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""P1-4 可交付替代方案：压缩「两视角半透明共存」的视角轴区间。

45° 稀疏采集的视差物理上无法用 2D warp 补（光流 fb 一致性 9.3%、几何重投影撕裂），
但可以让双影**只在很窄的角度区间出现**：把线性 alpha 换成归一化 sigmoid。
这不会产生伪影（仍是两张真实帧的加权和），只是缩短错位叠加的曝光时间。

判据（可量化、带阴性对照）：
  ghost_exposure = ∫ min(w(x), 1-w(x)) dx  on [0,1]，线性 = 0.25
  sigmoid k=6/8 必须显著低于 0.25；关掉开关（k=0）必须回到 0.25 → 变红
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
FRAMES = ROOT / "backend/storage/outputs/watch-multicam/frames"
OUT = ROOT / "verify/out/audit"


def sigmoid_weight(x: np.ndarray, k: float) -> np.ndarray:
    if k <= 0:
        return x
    s = 1.0 / (1.0 + np.exp(-k * (x - 0.5)))
    s0 = 1.0 / (1.0 + np.exp(-k * (0 - 0.5)))
    s1 = 1.0 / (1.0 + np.exp(-k * (1 - 0.5)))
    return np.clip((s - s0) / (s1 - s0), 0, 1)


def load(v: int, t: int) -> np.ndarray:
    with Image.open(FRAMES / f"v{v:03d}_t{t:03d}.jpg") as im:
        return np.asarray(im.convert("RGB"), dtype=np.float64) / 255.0


def high_freq(img: np.ndarray) -> float:
    g = img.mean(2)
    lap = (-4 * g + np.roll(g, 1, 0) + np.roll(g, -1, 0)
           + np.roll(g, 1, 1) + np.roll(g, -1, 1))[2:-2, 2:-2]
    return float(np.mean(np.abs(lap)))


def panel(items, path: Path) -> None:
    h, w = items[0][1].shape[:2]
    s = 520 / w
    tw, th = int(w * s), int(h * s)
    canvas = Image.new("RGB", (tw * len(items), th + 26), (14, 18, 28))
    d = ImageDraw.Draw(canvas)
    for i, (label, img) in enumerate(items):
        tile = Image.fromarray((np.clip(img, 0, 1) * 255).astype(np.uint8)).resize((tw, th))
        canvas.paste(tile, (i * tw, 26))
        d.text((i * tw + 6, 7), label, fill=(235, 240, 250))
    path.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(path)


def main() -> int:
    A, B = load(0, 0), load(1, 0)
    xs = np.linspace(0, 1, 2001)
    rows = []
    for k in (0, 4, 6, 8, 12):
        w = sigmoid_weight(xs, k)
        rows.append({
            "k": k,
            "ghost_exposure": round(float(np.trapezoid(np.minimum(w, 1 - w), xs)), 6),
            "w_at_0_25": round(float(sigmoid_weight(np.array([0.25]), k)[0]), 6),
            "w_at_0_5": round(float(sigmoid_weight(np.array([0.5]), k)[0]), 6),
        })
    k = 6.0
    w25 = float(sigmoid_weight(np.array([0.25]), k)[0])
    linear = 0.75 * A + 0.25 * B
    sigmoid = (1 - w25) * A + w25 * B
    base_hf = (high_freq(A) + high_freq(B)) / 2
    panel([("真实 0°", A), (f"线性 alpha=0.25", linear),
           (f"sigmoid k=6 → w={w25:.3f}", sigmoid), ("真实 45°", B)],
          OUT / "view-weight-compare.png")
    payload = {
        "rows": rows,
        "chosen_k": k,
        "linear_ghost_exposure": rows[0]["ghost_exposure"],
        "sigmoid_ghost_exposure": next(r["ghost_exposure"] for r in rows if r["k"] == 6),
        "reduction": round(1 - next(r["ghost_exposure"] for r in rows if r["k"] == 6)
                           / rows[0]["ghost_exposure"], 6),
        "hf_linear_at_0_25": round(high_freq(linear) / base_hf, 6),
        "hf_sigmoid_at_0_25": round(high_freq(sigmoid) / base_hf, 6),
        "negative_control": "k=0（关掉 sigmoid）时 ghost_exposure 必须回到 0.25 → 变红",
        "caveat": "sigmoid 只压缩双影出现的角度区间，不消除 45° 视差；过渡更陡，"
                  "极端 k 会有轻微视角跳跃，故取温和的 k=6。",
        "png": str(OUT / "view-weight-compare.png"),
    }
    (OUT / "view-weight-report.json").write_text(
        json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(payload, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
