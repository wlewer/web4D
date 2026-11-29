"""离线复现 Player.tsx:598-611 的双线性混合，量化「飘逸/发虚」根因。

不改产品代码。用真实帧复现两件事：
  1) 4 次 globalAlpha 的 source-over 累积 != 双线性加权和（顺序依赖 + 亮度塌陷）
  2) 相邻 45 度视角的线性淡入本身就是错位叠加，高频边缘必然损失（双影/糊）

阴性对照：4 帧取同一张图（没有视角/时间变化）时，正确路径亮度必须不变，
错误路径仍应暗 ~31.6% —— 证明这是混合实现缺陷，不是素材噪声。
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
FRAMES = ROOT / "backend/storage/outputs/watch-multicam/frames"
OUT = ROOT / "verify/out/audit"
OUT.mkdir(parents=True, exist_ok=True)


def load(v: int, t: int) -> np.ndarray:
    p = FRAMES / f"v{v:03d}_t{t:03d}.jpg"
    with Image.open(p) as im:
        return np.asarray(im.convert("RGB"), dtype=np.float64) / 255.0


def canvas_accumulate(frames: list[np.ndarray], weights: list[float]) -> np.ndarray:
    """模拟 Canvas 2D clearRect + 连续 drawImage(globalAlpha=w) 的 source-over。"""
    acc = np.zeros_like(frames[0])          # premultiplied RGB, 黑底透明
    a = 0.0
    for src, w in zip(frames, weights):
        acc = src * w + acc * (1.0 - w)
        a = w + a * (1.0 - w)
    return acc, a


def correct_bilinear(frames: list[np.ndarray], weights: list[float]) -> np.ndarray:
    out = np.zeros_like(frames[0])
    for src, w in zip(frames, weights):
        out = out + src * w
    return out


def high_freq(img: np.ndarray) -> float:
    g = img.mean(2)
    lap = (-4 * g + np.roll(g, 1, 0) + np.roll(g, -1, 0)
           + np.roll(g, 1, 1) + np.roll(g, -1, 1))[2:-2, 2:-2]
    return float(np.mean(np.abs(lap)))


def panel(images: list[np.ndarray], labels: list[str], path: Path) -> None:
    h, w = images[0].shape[:2]
    scale = 640 / w
    tw, th = int(w * scale), int(h * scale)
    canvas = Image.new("RGB", (tw * len(images), th + 28), (14, 18, 28))
    d = ImageDraw.Draw(canvas)
    for i, (img, label) in enumerate(zip(images, labels)):
        arr = np.clip(img * 255, 0, 255).astype(np.uint8)
        tile = Image.fromarray(arr).resize((tw, th))
        canvas.paste(tile, (i * tw, 28))
        d.text((i * tw + 8, 8), label, fill=(230, 235, 245))
    canvas.save(path)


def main() -> None:
    report: dict = {}

    # --- 主实验：alpha=0.5, ta=0.5（视角轴与时间轴都在正中间） --------------
    v0t0, v0t1, v1t0, v1t1 = load(0, 0), load(0, 1), load(1, 0), load(1, 1)
    frames = [v0t0, v0t1, v1t0, v1t1]
    w = [0.25, 0.25, 0.25, 0.25]  # a00/a01/a10/a11

    wrong, alpha_final = canvas_accumulate(frames, w)
    right = correct_bilinear(frames, w)

    report["midpoint"] = {
        "weights": w,
        "canvas_final_alpha": round(alpha_final, 6),
        "canvas_effective_weights": [round(x, 6) for x in
                                     [0.25, 0.25 * 0.75, 0.25 * 0.75**2, 0.25 * 0.75**3]],
        "canvas_weight_sum": round(sum(0.25 * 0.75**i for i in range(4)), 6),
        "brightness_wrong": round(float(wrong.mean()), 6),
        "brightness_correct": round(float(right.mean()), 6),
        "brightness_ratio": round(float(wrong.mean() / max(right.mean(), 1e-9)), 6),
        "mean_abs_diff": round(float(np.abs(wrong - right).mean()), 6),
        "high_freq_correct": round(high_freq(right), 6),
        "high_freq_any_single": round(float(np.mean([high_freq(f) for f in frames])), 6),
    }

    panel([wrong, right, np.abs(wrong - right) * 3],
          ["A: Player.tsx 现状 (source-over 累积)",
           "B: 正确双线性加权和",
           "C: |A-B| x3 (差异)"],
          OUT / "blend-midpoint.png")

    # --- 阴性对照：4 帧完全相同 ----------------------------------------------
    same = [v0t0] * 4
    wrong_same, a_same = canvas_accumulate(same, w)
    right_same = correct_bilinear(same, w)
    report["negative_control_same_frame"] = {
        "expect": "正确路径亮度不变(≈源帧)，错误路径仍暗 ~31.6%",
        "source_brightness": round(float(v0t0.mean()), 6),
        "wrong_brightness": round(float(wrong_same.mean()), 6),
        "correct_brightness": round(float(right_same.mean()), 6),
        "wrong_over_correct": round(float(wrong_same.mean() / max(right_same.mean(), 1e-9)), 6),
        "canvas_final_alpha": round(a_same, 6),
        "verdict": "RED_IF_FIXED" if abs(wrong_same.mean() - right_same.mean()) > 1e-3 else "BROKEN"
    }

    # --- 顺序依赖：同样的 4 帧，换个绘制顺序颜色就变 ---------------------------
    order2 = [v1t1, v1t0, v0t1, v0t0]
    wrong2, _ = canvas_accumulate(order2, w)
    report["order_dependence"] = {
        "expect": "正确双线性与顺序无关；Canvas 累积顺序一换颜色就变",
        "mean_abs_diff_between_orders": round(float(np.abs(wrong - wrong2).mean()), 6),
        "max_abs_diff": round(float(np.abs(wrong - wrong2).max()), 6),
    }

    # --- 视角错位本身带来的高频损失（双影/糊，与混合实现无关） ------------------
    blend_half = 0.5 * v0t0 + 0.5 * v1t0
    report["view_axis_ghosting"] = {
        "expect": "45° 间隔两视角线性淡入，高频必然低于任一单帧（双影）",
        "high_freq_v0": round(high_freq(v0t0), 6),
        "high_freq_v1": round(high_freq(v1t0), 6),
        "high_freq_blend": round(high_freq(blend_half), 6),
        "retention_vs_mean_single": round(
            float(high_freq(blend_half) / ((high_freq(v0t0) + high_freq(v1t0)) / 2)), 6),
    }
    panel([v0t0, blend_half, v1t0],
          ["v000_t000 (真实视角)", "alpha=0.5 线性淡入 (双影)", "v001_t000 (真实视角)"],
          OUT / "view-axis-ghosting.png")

    # --- 程序化 / 视频矩阵路径的正确做法（对照：做对的那一套） ------------------
    # Player.tsx:613-621 先在 offA/offB 各自不透明绘制，再整体 alpha 混合
    offA = 0.5 * v0t0 + 0.5 * v0t1  # 时间轴先混合，不透明
    offB = 0.5 * v1t0 + 0.5 * v1t1
    two_stage = 0.5 * offA + 0.5 * offB
    report["two_stage_reference"] = {
        "source": "Player.tsx:613-621 (proc) / 565-584 (video-matrix)",
        "brightness": round(float(two_stage.mean()), 6),
        "diff_vs_correct_bilinear": round(float(np.abs(two_stage - right).mean()), 9),
        "verdict": "IDENTICAL_TO_CORRECT" if np.abs(two_stage - right).mean() < 1e-9 else "DIFF"
    }

    (OUT / "blend-math-report.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
