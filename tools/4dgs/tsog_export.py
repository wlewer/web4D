#!/usr/bin/env python3
"""`.4dgs` → `.tsog` 导出器（TSOG v1 / playback profile 1）

TSOG 是 OpsiClear-4DGS 独立维护的 4D 高斯**播放**规范（release 1.0.0，2026-10-12，
Apache-2.0，带 MUST 条款）。它与本项目的 `.4dgs` 容器**时间模型同构**：

    .4dgs                                   TSOG v1 §6.3 + §7
    OPAC · exp(−0.5·((t−μt)/σt)²)      ↔    baseAlpha · exp(−0.5·(dt/sigma)²)
    POS0 + MOTN·(t−μt)                 ↔    position + velocity·(t−center)

差别只在**编码**：
  * `.4dgs`  f32/f16 raw section —— 母版，无损、可复现、能做逐位判据
  * `.tsog`  ZIP + 无损 WebP(VP8L) + 量化 —— 分发，体积小、有生态，**必然有损**

所以本导出器的目标不是「等价」，而是「**在可度量的损失内，产出能被第三方播放器
直接打开的文件**」。所有有损环节都必须回报误差，不许静默。

有损环节（每一处都量化并在 `--report` 里回报）：
  1. `means`    位置走 signed-log 域 → 16 位量化（65535 级）
  2. `scales`   log-scale → 共享 codebook（≤256 级）  ← 损失最大的一环
  3. `quats`    四元数省略绝对值最大分量 → 三分量各 8 位
  4. `sh0`      DC 系数 → 共享 codebook（≤256 级）
  5. `timeline` center / sigma → 16 位；**sigma 上限按分位截断**（规范要求 sigma 为正，
                无「恒活跃」表示，故 σt<=0 的点用上限值表达「全片可见」）
  6. `temporal` velocity → 16 位

用法：
    python tools/4dgs/tsog_export.py export a.4dgs -o a.tsog --duration 11
    python tools/4dgs/tsog_export.py export a.4dgs -o a.tsog --duration 11 --report r.json

验收：`verify/check_tsog_export.mjs`（用官方 `tools/validate-tsog.mjs` 判容器层 +
本地像素解码判数值层）。
"""

from __future__ import annotations

import argparse
import importlib
import json
import os
import sys
import zipfile
from io import BytesIO

import numpy as np

_HERE = os.path.dirname(os.path.abspath(__file__))
if _HERE not in sys.path:
    sys.path.insert(0, _HERE)

ref = importlib.import_module("4dgs_ref")
ftgs = importlib.import_module("ftgs_ply")

#: TSOG playback profile 1（见 TSOG-SPEC §1）
TSOG_PROFILE_ID = "org.opsiclear.tsog-playback"
TSOG_PROFILE_VERSION = 1

#: codebook 上限由规范钉死为 256（`A codebook is an array of 1–256 numbers`）
CODEBOOK_MAX = 256

#: 属性图宽度。规范要求 W*H >= count 且 W,H <= 16384。1024 对 100 万点以内都很均衡。
GRID_W = 1024

#: 「全片可见」的实用阈值（归一化 σ）。归一化时间下 dt 最大为 1，
#: σ=4 时最差时刻门控为 exp(−0.5/16) = 0.969，视觉上等价于常亮。
#:
#: 为什么不能用分位截断：σ/D 的分布是**双峰**的——绝大多数点是很窄的窗
#: （婚礼中位 0.0041），少数是「恒活跃」（可到 5454）。按 99.9 分位定上限，
#: 上限会被那少数点拉到 1e4 量级，16 位线性量化的绝对精度变成 0.18，
#: 直接把所有窄窗压成 0（实测 σ 相对误差中位 94.8%）。**分位截断在双峰上失效。**
ALWAYS_VISIBLE_SIGMA = 4.0

#: σ 相对误差超过该比例的点，单独计数上报（极端窄窗受 16 位线性量化限制）
SIGMA_BAD_REL = 0.10

_SQRT2 = float(np.sqrt(2.0))


# ---------------------------------------------------------------------------
# 1D codebook（分位初始化 + Lloyd 迭代）
# ---------------------------------------------------------------------------

def _kmeans1d(values: np.ndarray, k: int, iters: int = 4) -> tuple[np.ndarray, np.ndarray]:
    """把任意长度的一维数值聚类成 ≤k 个中心，返回 (centers, labels)。

    为什么不用等距量化：codebook 允许**任意**数值（规范原文 `array of 1–256 numbers`），
    按分位放中心能把量化误差压到远小于等距。等距在长尾分布（log-scale / SH DC 都是）
    上会把 90% 的中心浪费在没人用的区间。
    """
    v = np.asarray(values, dtype=np.float64).ravel()
    if v.size == 0:
        return np.zeros(1), np.zeros(0, dtype=np.int32)
    lo, hi = float(v.min()), float(v.max())
    if not np.isfinite(lo) or not np.isfinite(hi):
        raise ValueError("codebook 输入含非有限值")
    if hi <= lo:
        return np.array([lo]), np.zeros(v.size, dtype=np.int32)

    k = int(min(k, max(1, v.size)))
    order = np.argsort(v, kind="stable")
    vs = v[order]

    def assign(centers: np.ndarray) -> np.ndarray:
        # searchsorted 要求 centers 单调；下面每次更新后都强制单调
        idx = np.searchsorted(centers, vs)
        idx = np.clip(idx, 1, len(centers) - 1)
        left, right = centers[idx - 1], centers[idx]
        return np.where(np.abs(vs - left) <= np.abs(vs - right), idx - 1, idx)

    if k == 1:
        centers = np.array([float((lo + hi) / 2.0)])
        labels = np.zeros(v.size, dtype=np.int32)
    else:
        qs = (np.arange(k) + 0.5) / k
        centers = np.quantile(v, qs)
        centers[0], centers[-1] = lo, hi
        centers = np.maximum.accumulate(centers)
        for _ in range(iters):
            lab = assign(centers)
            s = np.bincount(lab, weights=vs, minlength=k)
            c = np.bincount(lab, minlength=k)
            new = np.where(c > 0, s / np.maximum(c, 1), centers)
            new = np.sort(new)                     # 去空簇 + 保单调
            # **强制覆盖值域**：Lloyd 目标是最小化均方误差，会把中心往密集区收缩、
            # 丢掉稀疏的端点。实测 SH DC 的 codebook 只覆盖到 ±1.55，而真实值到 ±1.88
            # （差 17.7%，画面级偏色）。对这几类量，值域覆盖比 MSE 最优更重要。
            new[0], new[-1] = lo, hi
            if np.array_equal(new, centers):
                centers = new
                break
            centers = new
        labels = assign(centers)

    out = np.empty(v.size, dtype=np.int32)
    out[order] = labels
    # **裁掉未使用的中心**（remap 成紧凑索引）。
    # 分位初始化会造出大量空簇，收敛后它们原地不动，形成「死中心」：
    # 既白占 meta.json 体积，又让索引变成 {0,85,171} 这种稀疏集合
    # （实测 scales 只有 3 个唯一值时，256 项 codebook 里 253 项没人用）。
    used = np.unique(out)
    if used.size < len(centers):
        remap = np.full(len(centers), -1, dtype=np.int64)
        remap[used] = np.arange(used.size)
        centers = centers[used]
        out = remap[out].astype(np.int32)
    return centers, out


def _quant_err(values: np.ndarray, centers: np.ndarray, labels: np.ndarray) -> dict:
    """量化误差统计（相对，分母用该量的自然尺度而非逐个值，避免零点附近爆炸）。"""
    v = np.asarray(values, dtype=np.float64).ravel()
    q = centers[labels]
    d = np.abs(v - q)
    scale = max(float(np.percentile(np.abs(v), 99)), 1e-12)
    return {
        "median_rel_p99scale": float(np.median(d) / scale),
        "p95_rel_p99scale": float(np.percentile(d, 95) / scale),
        "max_abs": float(d.max()),
        "levels": int(len(centers)),
    }


# ---------------------------------------------------------------------------
# 图像打包
# ---------------------------------------------------------------------------

def _grid(n: int, width: int = GRID_W) -> tuple[int, int]:
    """返回 (W, H)，满足 W*H >= n。"""
    w = min(width, 16384)
    h = max(1, -(-n // w))
    if h > 16384:
        raise ValueError(f"{n} 点需要 H={h} > 16384（WebP 上限），请增大宽度或分块")
    return w, h


def _to_webp(arr: np.ndarray, n: int, channels: int) -> bytes:
    """把 [N, channels] 的 uint8 铺进行主序网格，写成无损 WebP（VP8L）。

    `exact=True` 是硬要求：否则 Pillow 在低 alpha 时可能改动 RGB 值，
    而 TSOG 明文要求 `MUST recover raw 8-bit R,G,B,A values`。
    """
    from PIL import Image

    if arr.shape != (n, channels):
        raise ValueError(f"像素数组形状 {arr.shape} != ({n}, {channels})")
    w, h = _grid(n)
    mode = {3: "RGB", 4: "RGBA"}[channels]
    buf = np.zeros((h * w, channels), dtype=np.uint8)
    buf[:n] = arr
    img = Image.fromarray(buf.reshape(h, w, channels), mode)
    out = BytesIO()
    img.save(out, format="WEBP", lossless=True, quality=100, method=4, exact=True)
    return out.getvalue()


def _quantize_u16(v: np.ndarray, lo: float, hi: float) -> np.ndarray:
    """把 v 线性映射到 0..65535（uint16）。lo==hi 时返回全 0（规范允许等端点=常量）。"""
    v = np.asarray(v, dtype=np.float64)
    if hi <= lo:
        return np.zeros(v.shape, dtype=np.uint16)
    q = np.rint((v - lo) / (hi - lo) * 65535.0)
    return np.clip(q, 0, 65535).astype(np.uint16)


# ---------------------------------------------------------------------------
# 各属性编码
# ---------------------------------------------------------------------------

def _signed_log(p: np.ndarray) -> np.ndarray:
    """TSOG §5.1 的逆：position = sign(n)·(exp(|n|)−1)  ⇒  n = sign(p)·log1p(|p|)。"""
    p = np.asarray(p, dtype=np.float64)
    return np.sign(p) * np.log1p(np.abs(p))


def encode_means(pos0: np.ndarray) -> tuple[dict, bytes, bytes, dict]:
    n = pos0.shape[0]
    nrm = _signed_log(pos0)
    mins = nrm.min(axis=0).astype(np.float64)
    maxs = nrm.max(axis=0).astype(np.float64)
    q = np.stack([_quantize_u16(nrm[:, a], mins[a], maxs[a]) for a in range(3)], axis=1)
    low = (q & 0xFF).astype(np.uint8)
    high = (q >> 8).astype(np.uint8)
    # 往返误差（signed-log 域 → 16 位 → 反变换回世界坐标）
    nrm_back = np.stack([mins[a] + (maxs[a] - mins[a]) * (q[:, a] / 65535.0)
                         for a in range(3)], axis=1)
    back = np.sign(nrm_back) * np.expm1(np.abs(nrm_back))
    err = float(np.abs(back - pos0).max())
    return (
        {"mins": mins.tolist(), "maxs": maxs.tolist()},
        _to_webp(low, n, 3), _to_webp(high, n, 3),
        {"max_abs_world": err},
    )


def encode_scales(scale_lin: np.ndarray) -> tuple[dict, bytes, dict]:
    n = scale_lin.shape[0]
    log_s = np.log(np.maximum(scale_lin, 1e-20))
    centers, labels = _kmeans1d(log_s.ravel(), CODEBOOK_MAX)
    idx = labels.reshape(n, 3).astype(np.uint8)
    # 往返：exp(codebook[label]) 与原始线性 scale 比
    rec = np.exp(centers[labels]).reshape(n, 3)
    rel = np.abs(rec - scale_lin) / np.maximum(scale_lin, 1e-20)
    return ({"codebook": centers.tolist()}, _to_webp(idx, n, 3),
            {"quant": _quant_err(log_s.ravel(), centers, labels),
             "linear_scale_rel_median": float(np.median(rel)),
             "linear_scale_rel_p95": float(np.percentile(rel, 95))})


def _quat_wxyz_to_matrix(q: np.ndarray) -> np.ndarray:
    """批量四元数（w,x,y,z）→ 旋转矩阵 [n,3,3]（TSOG §5.2 的 row-major 形式）。"""
    w, x, y, z = q[:, 0], q[:, 1], q[:, 2], q[:, 3]
    R = np.empty((q.shape[0], 3, 3), dtype=np.float64)
    R[:, 0, 0] = 1 - 2 * (y * y + z * z); R[:, 0, 1] = 2 * (x * y - w * z); R[:, 0, 2] = 2 * (x * z + w * y)
    R[:, 1, 0] = 2 * (x * y + w * z); R[:, 1, 1] = 1 - 2 * (x * x + z * z); R[:, 1, 2] = 2 * (y * z - w * x)
    R[:, 2, 0] = 2 * (x * z - w * y); R[:, 2, 1] = 2 * (y * z + w * x); R[:, 2, 2] = 1 - 2 * (x * x + y * y)
    return R


def _cov_from_quat_scale(q_wxyz: np.ndarray, scale: np.ndarray) -> np.ndarray:
    """Σ = R·diag(s²)·Rᵀ，返回 [n,6]（xx,xy,xz,yy,yz,zz）。"""
    R = _quat_wxyz_to_matrix(q_wxyz)
    Sig = np.einsum("nij,nj,nkj->nik", R, scale * scale, R)
    return np.stack([Sig[:, 0, 0], Sig[:, 0, 1], Sig[:, 0, 2],
                     Sig[:, 1, 1], Sig[:, 1, 2], Sig[:, 2, 2]], axis=1)


def encode_quats(quat_xyzw: np.ndarray, scale_lin: np.ndarray) -> tuple[dict, bytes, dict]:
    """TSOG §5.2：wxyz 顺序，省略绝对值最大分量，A 通道 252+omitted。

    误差判据用 **Σ 的相对 Frobenius 差**，不是四元数逐分量差。理由：四元数表示不唯一
    （`q` 与 `−q` 同一旋转；协方差接近各向同性时特征向量本身不唯一），逐分量比较会
    给出 1.414（=√2，两个正交四元数）这种看似灾难、实则同一旋转的假误差。
    """
    n = quat_xyzw.shape[0]
    q = ftgs._xyzw_to_wxyz(np.asarray(quat_xyzw, dtype=np.float64))
    norm = np.linalg.norm(q, axis=1, keepdims=True)
    if not np.all(norm > 0):
        raise ValueError("存在零四元数，无法编码")
    q = q / np.maximum(norm, 1e-30)

    omitted = np.argmax(np.abs(q), axis=1).astype(np.uint8)  # 并列时取第一个
    # TSOG §5.2 硬约束：`The omitted component is nonnegative`。
    # 解码端用 `sqrt(max(0, 1-Σkept²))` 还原缺失分量，**天然只给非负值**，所以编码端
    # 必须先把 q 整体取反到「省略分量 ≥ 0」。否则每个「省略分量为负」的点都会被翻成
    # 镜像旋转（Σ 全错），而 w>=0 规范化并不能保证这一点。
    # 这个坑在小样本上测不出来：对称协方差解出的四元数 w=1、omitted=w，恒为正。
    neg = q[np.arange(n), omitted] < 0
    if neg.any():
        q[neg] *= -1.0
    # 取反不改变各分量绝对值，argmax 结论不变

    mask = np.ones((n, 4), dtype=bool)
    mask[np.arange(n), omitted] = False
    kept = q[mask].reshape(n, 3)

    px = np.rint((kept * _SQRT2 + 1.0) * 0.5 * 255.0)
    px = np.clip(px, 0, 255).astype(np.uint8)
    rgba = np.zeros((n, 4), dtype=np.uint8)
    rgba[:, :3] = px
    rgba[:, 3] = (252 + omitted).astype(np.uint8)

    # 按规范公式解回来，量误差（直接比四元数绝对差；q 与 −q 同一旋转）
    kept2 = (2.0 * px.astype(np.float64) / 255.0 - 1.0) / _SQRT2
    missing = np.sqrt(np.maximum(0.0, 1.0 - (kept2 ** 2).sum(axis=1)))
    # 向量化回填：布尔掩码按行优先填充，与 kept2 的排布一致。
    # （早期写成 `for i in range(n)`，40 万点时会慢到被超时杀掉。）
    rec = np.empty((n, 4), dtype=np.float64)
    rec[mask] = kept2.ravel()
    rec[np.arange(n), omitted] = missing
    rec /= np.maximum(np.linalg.norm(rec, axis=1, keepdims=True), 1e-30)
    # 旋转不变判据：量化后的 (quat, scale) 与原 Σ 比
    cov0 = _cov_from_quat_scale(q, np.asarray(scale_lin, dtype=np.float64))
    cov1 = _cov_from_quat_scale(rec, np.asarray(scale_lin, dtype=np.float64))
    num = float(np.sum((cov1 - cov0) ** 2))
    den = float(np.sum(cov0 ** 2))
    cov_rel = (num / den) ** 0.5 if den > 0 else 0.0
    return ({"files": ["quats.webp"]}, _to_webp(rgba, n, 4),
            {"cov_frobenius_rel": cov_rel, "omitted_hist": np.bincount(omitted, minlength=4).tolist()})


def encode_sh0(sh: np.ndarray, opac: np.ndarray) -> tuple[dict, bytes, dict]:
    """§5.3：R,G,B = DC 系数的 codebook 索引；A = 已是线性的 alpha（禁止 sigmoid）。"""
    n = sh.shape[0]
    dc = np.asarray(sh[:, :3], dtype=np.float64)
    centers, labels = _kmeans1d(dc.ravel(), CODEBOOK_MAX)
    idx = labels.reshape(n, 3).astype(np.uint8)
    rgba = np.zeros((n, 4), dtype=np.uint8)
    rgba[:, :3] = idx
    rgba[:, 3] = np.clip(np.rint(opac * 255.0), 0, 255).astype(np.uint8)
    rec = centers[labels].reshape(n, 3)
    d = np.abs(rec - dc)
    return ({"codebook": centers.tolist()}, _to_webp(rgba, n, 4),
            {"quant": _quant_err(dc.ravel(), centers, labels),
             "alpha_max_abs": float(np.abs(rgba[:, 3].astype(np.float64) / 255.0 - opac).max())})


def encode_timeline(mu_t: np.ndarray, sigma_t: np.ndarray, duration: float,
                    always_sigma: float = ALWAYS_VISIBLE_SIGMA) -> tuple[dict, bytes, bytes, dict]:
    n = mu_t.shape[0]
    center = np.asarray(mu_t, dtype=np.float64) / duration

    sig = np.asarray(sigma_t, dtype=np.float64)
    sig_norm = sig / duration

    c_lo, c_hi = float(center.min()), float(center.max())
    # 上限必须随 center 的实际范围自适应：TSOG §6.3 明文允许 center 落在 [0,1] 之外
    # （`Centers MAY be outside that range`），此时最远时刻的距离 dt 可以 > 1。
    # 实测火箭 800k 的 μt 到 −50 s → center = −1.47，dt 最大 2.47；
    # 若仍写死 σ=4，最差门控只有 exp(−0.5·(2.47/4)²) = 0.827，该点会明显变暗。
    # 3.3 来自 1/sqrt(2·ln(1/0.95)) ≈ 3.12，加余量。
    dt_max = max(abs(0.0 - c_lo), abs(0.0 - c_hi), abs(1.0 - c_lo), abs(1.0 - c_hi))
    gate_sigma = max(float(always_sigma), 3.3 * dt_max)

    # TSOG 只能表达「有限的正 σ」，没有容器契约里 `σt<=0` 的「恒活跃」。
    # 凡是 σt<=0、或 σt/D 已宽到「全片可见」（>= gate_sigma）的点，
    # 统一用上限值表达——语义上它们本来就等价于常亮，不应占用宝贵的量化区间。
    wide = (~(sig > 0)) | (sig_norm >= gate_sigma)
    active = ~wide
    if not active.any():
        raise ValueError("该容器的 σt 全部落在「全片可见」一侧，没有可量化的时间窗")

    s_lo = max(float(sig_norm[active].min()), 1e-6)
    s_hi = max(gate_sigma, s_lo * 1.0001)
    enc_sigma = np.where(active, np.clip(sig_norm, s_lo, s_hi), s_hi)

    qc = _quantize_u16(center, c_lo, c_hi)
    qs = _quantize_u16(enc_sigma, s_lo, s_hi)
    low = np.zeros((n, 4), dtype=np.uint8)
    high = np.zeros((n, 4), dtype=np.uint8)
    low[:, 0] = (qc & 0xFF).astype(np.uint8)   # R = center 低字节
    low[:, 1] = (qs & 0xFF).astype(np.uint8)   # G = sigma 低字节
    high[:, 0] = (qc >> 8).astype(np.uint8)
    high[:, 1] = (qs >> 8).astype(np.uint8)

    rec_s = s_lo + (s_hi - s_lo) * (qs.astype(np.float64) / 65535.0)
    # 误差只在 active 点上有意义：wide 点的真值本就等价于「1」
    rel = np.abs(rec_s[active] - sig_norm[active]) / np.maximum(sig_norm[active], 1e-12)
    meta = {
        "type": 1,
        "mins": [c_lo, s_lo],
        "maxs": [c_hi, s_hi],
        "files": ["timeline_l.webp", "timeline_u.webp"],
    }
    report = {
        "gate_sigma": gate_sigma,
        "dt_max": dt_max,
        "always_visible_points": int(wide.sum()),
        "always_visible_ratio": float(wide.mean()),
        "active_sigma_min_norm": s_lo,
        "active_sigma_max_norm": float(sig_norm[active].max()),
        "sigma_rel_median": float(np.median(rel)),
        "sigma_rel_p95": float(np.percentile(rel, 95)),
        "sigma_rel_max": float(rel.max()),
        "sigma_bad_ratio": float((rel > SIGMA_BAD_REL).mean()),
        "abs_quant_step_norm": (s_hi - s_lo) / 65535.0,
    }
    return meta, _to_webp(low, n, 4), _to_webp(high, n, 4), report


def encode_velocity(motion: np.ndarray, duration: float) -> tuple[dict, bytes, bytes, dict]:
    """§7：velocity 单位是 scene units / **归一化** clip time，故 = motion[单位/秒] × D。"""
    n = motion.shape[0]
    vel = np.asarray(motion, dtype=np.float64) * duration
    mins = vel.min(axis=0)
    maxs = vel.max(axis=0)
    q = np.stack([_quantize_u16(vel[:, a], mins[a], maxs[a]) for a in range(3)], axis=1)
    low = (q & 0xFF).astype(np.uint8)
    high = (q >> 8).astype(np.uint8)
    rec = np.stack([mins[a] + (maxs[a] - mins[a]) * (q[:, a] / 65535.0) for a in range(3)], axis=1)
    scale = max(float(np.percentile(np.abs(vel), 99)), 1e-12)
    meta = {"mins": [mins.tolist()], "maxs": [maxs.tolist()],
            "files": ["velocity_l.webp", "velocity_u.webp"]}
    return meta, _to_webp(low, n, 3), _to_webp(high, n, 3), {
        "max_abs": float(np.abs(rec - vel).max()),
        "median_rel_p99scale": float(np.median(np.abs(rec - vel)) / scale),
    }


# ---------------------------------------------------------------------------
# 主导出
# ---------------------------------------------------------------------------

def export_tsog(container, out_path: str, *, duration: float | None = None,
                always_sigma: float = ALWAYS_VISIBLE_SIGMA) -> dict:
    h = container.header
    n = h.num_points
    sec = container.sections
    dur = float(duration if duration is not None else h.duration)
    if not (dur > 0):
        raise ValueError("必须提供正的 --duration（TSOG 的时间是归一化的，需要秒时长换算）")

    for k in ("POS0", "COV6", "OPAC", "SH0C", "MOTN", "MUT0", "SGMT"):
        if k not in sec:
            raise ValueError(f"缺少必需 section：{k}")

    pos0 = np.asarray(sec["POS0"], dtype=np.float64)
    cov6 = np.asarray(sec["COV6"], dtype=np.float64)
    opac = np.asarray(sec["OPAC"], dtype=np.float64).reshape(-1)
    sh = np.asarray(sec["SH0C"], dtype=np.float64)
    motion = np.asarray(sec["MOTN"], dtype=np.float64)
    mu_t = np.asarray(sec["MUT0"], dtype=np.float64).reshape(-1)
    sigma_t = np.asarray(sec["SGMT"], dtype=np.float64).reshape(-1)

    if sh.shape[1] < 3:
        raise ValueError("SH0C 至少要有 3 列（DC）")
    if sh.shape[1] > 3:
        raise ValueError(
            f"该资产 SH 有 {sh.shape[1]} 列（degree={h.sh_degree}）。本导出器 v0.1 只写 SH0（DC），"
            "更高的 SH 需要 shN（centroids + labels 两张图 + palette），尚未实现——"
            "显式拒绝而不是静默丢色。")

    quat_xyzw, scale_lin = ftgs.cov6_to_quat_scale(cov6)

    print(f"[tsog] {n} 点 · D={dur}s · 网格 {_grid(n)}")
    means_meta, means_l, means_u, means_rep = encode_means(pos0)
    scales_meta, scales_img, scales_rep = encode_scales(scale_lin)
    quats_meta, quats_img, quats_rep = encode_quats(quat_xyzw, scale_lin)
    sh0_meta, sh0_img, sh0_rep = encode_sh0(sh, opac)
    tl_meta, tl_l, tl_u, tl_rep = encode_timeline(mu_t, sigma_t, dur, always_sigma)
    vel_meta, vel_l, vel_u, vel_rep = encode_velocity(motion, dur)

    meta = {
        "version": 1,
        "profile": {"id": TSOG_PROFILE_ID, "version": TSOG_PROFILE_VERSION},
        "count": int(n),
        "means": {**means_meta, "files": ["means_l.webp", "means_u.webp"]},
        "scales": {**scales_meta, "files": ["scales.webp"]},
        "quats": quats_meta,
        "sh0": {**sh0_meta, "files": ["sh0.webp"]},
        "timeline": tl_meta,
        "temporal": {"means": vel_meta},
        "playback": {"duration": dur, "fps": 30, "loop": True},
    }
    meta_bytes = json.dumps(meta, ensure_ascii=False, indent=1).encode("utf-8")

    entries = [
        ("meta.json", meta_bytes),
        ("means_l.webp", means_l), ("means_u.webp", means_u),
        ("scales.webp", scales_img),
        ("quats.webp", quats_img),
        ("sh0.webp", sh0_img),
        ("timeline_l.webp", tl_l), ("timeline_u.webp", tl_u),
        ("velocity_l.webp", vel_l), ("velocity_u.webp", vel_u),
    ]

    tmp = out_path + ".tmp"
    with zipfile.ZipFile(tmp, "w", zipfile.ZIP_STORED) as z:
        for name, data in entries:
            info = zipfile.ZipInfo(name, date_time=(2026, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_STORED
            info.external_attr = 0o644 << 16
            z.writestr(info, data)
    os.replace(tmp, out_path)

    report = {
        "num_points": int(n),
        "duration": dur,
        "grid": list(_grid(n)),
        "file_size": os.path.getsize(out_path),
        "means": means_rep,
        "scales": scales_rep,
        "quats": quats_rep,
        "sh0": sh0_rep,
        "timeline": tl_rep,
        "velocity": vel_rep,
        "entries": {name: len(data) for name, data in entries},
    }
    return report


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------

def _cmd_export(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(prog="tsog_export.py export")
    ap.add_argument("inp", help="输入 .4dgs")
    ap.add_argument("-o", "--out", required=True, help="输出 .tsog")
    ap.add_argument("--duration", type=float, default=None,
                    help="秒时长；缺省读容器 header")
    ap.add_argument("--always-sigma", type=float, default=ALWAYS_VISIBLE_SIGMA,
                    help=f"「全片可见」的归一化 σ 阈值（默认 {ALWAYS_VISIBLE_SIGMA}）")
    ap.add_argument("--report", default=None, help="把量化报告写成 JSON")
    a = ap.parse_args(argv)

    data = open(a.inp, "rb").read()
    container = ref.decode(data)
    rep = export_tsog(container, a.out, duration=a.duration, always_sigma=a.always_sigma)

    print(f"[tsog] {a.out}  {rep['file_size']/1e6:.2f} MB · {rep['num_points']} 点")
    print(f"  means   16bit signed-log   max|Δ|={rep['means']['max_abs_world']:.3e} (世界单位)")
    print(f"  scales  codebook {rep['scales']['quant']['levels']:>3d} 级  "
          f"线性 scale 相对误差 中位 {rep['scales']['linear_scale_rel_median']:.2%} / "
          f"p95 {rep['scales']['linear_scale_rel_p95']:.2%}")
    print(f"  quats   8bit×3+omitted     Σ 相对 Frobenius={rep['quats']['cov_frobenius_rel']:.3e}"
          f" · 省略分量分布 {rep['quats']['omitted_hist']}")
    print(f"  sh0     codebook {rep['sh0']['quant']['levels']:>3d} 级  "
          f"alpha max|Δ|={rep['sh0']['alpha_max_abs']:.3e}")
    tr = rep["timeline"]
    print(f"  timeline  σ∈[{tr['active_sigma_min_norm']:.4g}, {tr['active_sigma_max_norm']:.4g}]"
          f" 量化步长 {tr['abs_quant_step_norm']:.3e} · "
          f"相对误差 中位 {tr['sigma_rel_median']:.2%} / p95 {tr['sigma_rel_p95']:.2%}"
          f" / 超{SIGMA_BAD_REL:.0%} 的点 {tr['sigma_bad_ratio']:.2%}")
    print(f"            恒活跃(σ 用上限 {tr['gate_sigma']:.3g}，dt_max={tr['dt_max']:.3g}) "
          f"{tr['always_visible_points']} 点（{tr['always_visible_ratio']:.2%}）")
    print(f"  velocity 16bit             max|Δ|={rep['velocity']['max_abs']:.3e} (scene/归一化时间)")

    if a.report:
        with open(a.report, "w", encoding="utf-8") as f:
            json.dump(rep, f, ensure_ascii=False, indent=1)
        print(f"[tsog] 报告 → {a.report}")
    return 0


def main(argv: list[str]) -> int:
    if not argv or argv[0] in ("-h", "--help"):
        print(__doc__)
        return 0
    cmd, rest = argv[0], argv[1:]
    if cmd == "export":
        return _cmd_export(rest)
    print(f"未知子命令：{cmd}", file=sys.stderr)
    return 2


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
