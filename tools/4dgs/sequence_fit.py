#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
逐帧 3DGS PLY 序列 → 运动学拟合 → `.4dgs`
==========================================

覆盖哪个家族
------------
「形变场 + MLP」类框架（4DGaussians / 4DGT / Instant4D / 任何 3DGS 逐帧烘焙）不存
`velocity/muT/σT`，它们的时间语义藏在**每帧的采样**里。这类框架的通用产物是
`time_00000.ply … time_00NNN.ply`（4DGaussians 的 `export_perframe_3DGS.py` 就是这个命名），
文件本身是**标准 3DGS PLY**。

所以导入策略是：**从采样反解运动学**，把「序列」压成「显式参数」，再进 `.4dgs`。

反解公式（每点独立）
--------------------
设第 k 帧时刻 `t_k`，该点不透明度 `α_k`（线性值），权重 `W_k = max(α_k − floor, 0)`：

    加权时间质心   μt     = Σ W_k · t_k / Σ W_k
    加权位置均值   p̄      = Σ W_k · p_k / Σ W_k
    线性速度       motion = Σ W_k (t_k − μt)(p_k − p̄) / Σ W_k (t_k − μt)²
    时间窗（二阶矩）σt²    = Σ W_k (t_k − μt)² / Σ W_k
    参考位置       pos0   = p̄                       （即 t = μt 处的位置）

为什么用二阶矩而不是拟合对数曲线：若可见性权重真的是高斯窗
`W(t) = W₀·exp(-0.5((t−μt)/σt)²)`，则加权二阶中心矩**恰好等于 σt²**，
是矩估计而非非线性最小二乘——无初值、无迭代、不会陷局部极小。

可辨识性的硬边界（实测得出，不是猜的）
--------------------------------------
`σt` 靠二阶矩估计，帧数太少时该估计会退化到只由帧间隔决定（与真值无关）。
`verify/check_platform_import.py` 里做了 K=2..20 的恢复误差扫描，据此设了
`MIN_FRAMES_FOR_SIGMA`，低于它直接拒绝（而不是给个看似合理的错数）。

CLI
---
    python tools/4dgs/sequence_fit.py fit --dir out/gaussian_pertimestamp \
        --duration 4.0 -o scene.4dgs
"""

from __future__ import annotations

import glob
import json
import os
import re
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import importlib  # noqa: E402

ref = importlib.import_module("4dgs_ref")
ftgs = importlib.import_module("ftgs_ply")

#: σt 可辨识所需的最少帧数（**实测** K=2..20 扫描：K=8 → 14.4%，K=12 → 1.3%，
#: K=6 → 49%，K≤5 基本不可辨识；见 verify/check_platform_import.py 的 [C2] 表）
MIN_FRAMES_FOR_SIGMA = 12
#: 可见性权重下限：低于它视为「该帧不可见」，不参与拟合
WEIGHT_FLOOR = 1e-3
#: σt 超过时长的这个倍数 → 认为「恒活跃」，写成 0（容器契约：σT<=0 表示恒可见）
ALWAYS_ACTIVE_FACTOR = 3.0


def _list_frames(directory: str, pattern: str = "*.ply") -> list[str]:
    files = sorted(glob.glob(os.path.join(directory, pattern)))
    if not files:
        raise FileNotFoundError(f"{directory} 下没有匹配 {pattern} 的文件")

    def keyf(p: str) -> tuple:
        nums = re.findall(r"\d+", os.path.basename(p))
        return (int(nums[-1]) if nums else 0, os.path.basename(p))

    return sorted(files, key=keyf)


def _read_3dgs_frame(path: str) -> dict:
    """读标准 3DGS PLY（4DGaussians / 4DGT / Instant4D 通用布局）。"""
    props, comments, _fmt = ftgs.read_ply(path)
    for k in ("x", "y", "z", "opacity", "scale_0", "rot_0", "f_dc_0"):
        if k not in props:
            raise ValueError(f"{os.path.basename(path)} 不是标准 3DGS PLY：缺少 {k}")
    n = props["x"].shape[0]
    pos = np.stack([props["x"], props["y"], props["z"]], axis=1)
    opacity = ftgs._sigmoid(props["opacity"]).reshape(-1)
    scale = np.exp(np.stack([props[f"scale_{i}"] for i in range(3)], axis=1))
    quat = ftgs._wxyz_to_xyzw(np.stack([props[f"rot_{i}"] for i in range(4)], axis=1))
    sh_cols = [np.stack([props[f"f_dc_{i}"] for i in range(3)], axis=1)]
    rest = sorted([k for k in props if k.startswith("f_rest_")],
                  key=lambda s: int(s.rsplit("_", 1)[1]))
    if rest:
        sh_cols.append(np.stack([props[k] for k in rest], axis=1))
    sh = np.concatenate(sh_cols, axis=1)
    return {"pos": pos, "opacity": opacity, "scale": scale, "quat": quat, "sh": sh,
            "n": n, "comments": comments}


def fit_kinematics(pos: np.ndarray, alpha: np.ndarray, t: np.ndarray,
                   *, duration: float) -> dict:
    """纯数组核：从 [N,K,3] 位置与 [N,K] 线性不透明度解出运动学。

    与文件 IO 解耦，便于在内存里跑采样密度实验（`verify/check_platform_import.py` C3）。
    """
    pos = np.asarray(pos, dtype=np.float64)
    alpha = np.asarray(alpha, dtype=np.float64)
    t = np.asarray(t, dtype=np.float64)
    n, k_count = alpha.shape
    if pos.shape != (n, k_count, 3) or t.shape != (k_count,):
        raise ValueError(f"形状不匹配：pos{pos.shape} alpha{alpha.shape} t{t.shape}")

    W = np.maximum(alpha - WEIGHT_FLOOR, 0.0)
    wsum = W.sum(axis=1)
    visible = wsum > 1e-12

    mu_t = np.zeros(n, dtype=np.float64)
    pos0 = np.zeros((n, 3), dtype=np.float64)
    motion = np.zeros((n, 3), dtype=np.float64)
    sigma2 = np.zeros(n, dtype=np.float64)

    tk = t[None, :]
    mu_t[visible] = (W[visible] * tk).sum(axis=1) / wsum[visible]
    dt = tk - mu_t[:, None]
    pos0[visible] = (W[visible, :, None] * pos[visible]).sum(axis=1) / wsum[visible, None]
    den = (W * dt * dt).sum(axis=1)
    num = np.zeros((n, 3), dtype=np.float64)
    wdt = W * dt
    for k in range(k_count):
        num += wdt[:, k, None] * (pos[:, k, :] - pos0)
    fit_ok = visible & (den > 1e-12)
    motion[fit_ok] = num[fit_ok] / den[fit_ok, None]
    sigma2[fit_ok] = den[fit_ok] / wsum[fit_ok]

    sigma_t = np.sqrt(np.maximum(sigma2, 0.0))
    always = sigma_t > ALWAYS_ACTIVE_FACTOR * duration
    sigma_t[always] = 0.0
    sigma_t[~fit_ok] = 0.0
    motion[~fit_ok] = 0.0

    # 可观测性诊断：每点「有效可见帧数」（权重>0）
    n_vis = (W > 0).sum(axis=1)
    return {
        "pos0": pos0, "motion": motion, "mu_t": mu_t, "sigma_t": sigma_t,
        "peak": np.argmax(W, axis=1), "visible": visible, "fit_ok": fit_ok,
        "always": always,
        "stats": {
            "points_never_visible": int((~visible).sum()),
            "points_always_active": int(always.sum()),
            "visible_frames_median": float(np.median(n_vis)),
            "points_single_frame": int((n_vis == 1).sum()),
        },
    }


def fit_sequence(
    frames: list[str],
    *,
    duration: float,
    start_time: float = 0.0,
    stride: int = 1,
    allow_few_frames: bool = False,
) -> tuple[dict, dict]:
    """把逐帧序列拟合为 (pos0, motion, muT, σT) 并返回 .4dgs sections。"""
    files = frames[:: max(1, stride)]
    k_count = len(files)
    if k_count < 2:
        raise ValueError(f"至少需要 2 帧才能拟合运动，实际 {k_count} 帧")
    if k_count < MIN_FRAMES_FOR_SIGMA and not allow_few_frames:
        raise ValueError(
            f"只有 {k_count} 帧 < {MIN_FRAMES_FOR_SIGMA}，σt 不可辨识"
            f"（二阶矩会退化成帧间隔的函数，与真值无关）。"
            f"请增加采样帧数，或显式传 --allow-few-frames 接受 σt 不可信。"
        )

    t = start_time + np.linspace(0.0, duration, k_count, dtype=np.float64)
    first = _read_3dgs_frame(files[0])
    n = first["n"]

    pos = np.empty((n, k_count, 3), dtype=np.float32)
    alpha = np.empty((n, k_count), dtype=np.float32)
    for i, path in enumerate(files):
        f = _read_3dgs_frame(path)
        if f["n"] != n:
            raise ValueError(
                f"帧 {os.path.basename(path)} 点数 {f['n']} != 首帧 {n}；"
                "逐帧序列必须保持点数与顺序一致（形变场框架天然满足）"
            )
        pos[:, i, :] = f["pos"]
        alpha[:, i] = f["opacity"]

    fit = fit_kinematics(pos, alpha, t, duration=duration)
    pos0, motion, mu_t, sigma_t = fit["pos0"], fit["motion"], fit["mu_t"], fit["sigma_t"]
    peak = fit["peak"]

    # ---- 静态属性取该点「最可见」的那一帧 ----
    scale = np.empty((n, 3), dtype=np.float32)
    quat = np.empty((n, 4), dtype=np.float32)
    sh = np.empty((n, first["sh"].shape[1]), dtype=np.float32)
    for i, path in enumerate(files):
        sel = np.nonzero(peak == i)[0]
        if sel.size == 0:
            continue
        f = _read_3dgs_frame(path)
        scale[sel] = f["scale"][sel]
        quat[sel] = f["quat"][sel]
        sh[sel] = f["sh"][sel]

    n_sh = sh.shape[1]
    sh_degree = int(round((n_sh / 3) ** 0.5)) - 1
    if n_sh != 3 * (sh_degree + 1) ** 2:
        raise ValueError(f"SH 列数 {n_sh} 不是合法的 3(shDeg+1)²")

    sections = {
        "POS0": pos0.astype(np.float32),
        "COV6": ftgs.quat_scale_to_cov6(quat.astype(np.float64), scale.astype(np.float64)).astype(np.float32),
        "OPAC": alpha.max(axis=1).astype(np.float32),
        "SH0C": sh.astype(np.float16),
        "MOTN": motion.astype(np.float16),
        "MUT0": mu_t.astype(np.float16),
        "SGMT": sigma_t.astype(np.float16),
    }
    timeline = {
        "source": "perframe_3dgs_sequence",
        "frames_used": k_count,
        "stride": stride,
        "duration_seconds": duration,
        "estimator": "weighted-moment",
        "min_frames_for_sigma": MIN_FRAMES_FOR_SIGMA,
        "weight_floor": WEIGHT_FLOOR,
        **fit["stats"],
    }
    sections["TLIN"] = json.dumps(timeline, ensure_ascii=False).encode("utf-8")

    meta = {
        "num_points": n,
        "sh_degree": sh_degree,
        "start_time": start_time,
        "duration": duration,
        "stats": timeline,
    }
    return sections, meta


def _cmd_fit(argv: list[str]) -> int:
    import argparse

    p = argparse.ArgumentParser(prog="sequence_fit.py fit")
    p.add_argument("--dir", required=True, help="逐帧 PLY 目录")
    p.add_argument("--pattern", default="*.ply")
    p.add_argument("--duration", type=float, required=True, help="序列秒时长")
    p.add_argument("--start-time", type=float, default=0.0)
    p.add_argument("--stride", type=int, default=1, help="只取每 N 帧（降采样）")
    p.add_argument("--allow-few-frames", action="store_true")
    p.add_argument("-o", "--out", required=True)
    a = p.parse_args(argv)

    files = _list_frames(a.dir, a.pattern)
    print(f"[fit] {len(files)} 帧 · stride={a.stride} · duration={a.duration}s")
    sections, meta = fit_sequence(files, duration=a.duration, start_time=a.start_time,
                                 stride=a.stride, allow_few_frames=a.allow_few_frames)
    blob = ref.encode(sections, num_points=meta["num_points"], sh_degree=meta["sh_degree"],
                      start_time=meta["start_time"], duration=meta["duration"])
    with open(a.out, "wb") as f:
        f.write(blob)
    st = meta["stats"]
    print(f"[fit] {a.out}  {len(blob)/1e6:.2f} MB · {meta['num_points']} 点 · "
          f"sh_degree={meta['sh_degree']}")
    print(f"      从未可见 {st['points_never_visible']} · 恒活跃 {st['points_always_active']}")
    return 0


def main(argv: list[str]) -> int:
    if not argv or argv[0] in ("-h", "--help"):
        print(__doc__)
        return 0
    if argv[0] == "fit":
        return _cmd_fit(argv[1:])
    print(f"未知子命令：{argv[0]}", file=sys.stderr)
    return 2


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
