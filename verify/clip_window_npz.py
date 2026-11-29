"""把一段 4DV 解码 npz 裁到它的真实时间窗内（对应原厂 isSubSegmentActive）。

- 丢弃 μT 落在 [t0-margin, t1+margin] 之外的点（跨段脏尾）
- μT 钳到 [t0,t1]；σT 上限 sigma_max（默认 2s）
- 可选重采样到 --n 点（均匀步进，保持空间/时间顺序）

用法：
  python verify/clip_window_npz.py --npz verify/out/hq-cat.npz \
      --out verify/out/cat-seg00-win.npz --t0 0 --t1 5 --sigma-max 2
"""
import argparse
import json
from pathlib import Path

import numpy as np

ALWAYS_SIGMA = 50.0  # σT > 50s ⇒ 原厂「常显」哨兵（静态背景）


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--npz", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--t0", type=float, required=True)
    ap.add_argument("--t1", type=float, required=True)
    ap.add_argument("--margin", type=float, default=0.5)
    ap.add_argument("--sigma-max", type=float, default=2.0)
    ap.add_argument("--n", type=int, default=0)
    a = ap.parse_args()

    d = np.load(a.npz, allow_pickle=False)
    keys = [k for k in d.files if k != "meta"]
    mu = d["muT"]
    sigma = d["sigmaT"]
    # 原厂把静态背景（房间/地板）标成「常显哨兵」：σT 极大（实测 22026s）、
    # μT 为定点哨兵（如 -13.1）。它们不属于任何时间窗，但必须始终渲染；
    # 按 μT 窗口裁剪会把整个房间删掉（timtalk 实测画面只剩人物）。
    always = sigma > ALWAYS_SIGMA
    keep = always | ((mu >= a.t0 - a.margin) & (mu <= a.t1 + a.margin))
    idx = np.flatnonzero(keep)
    out = {k: d[k][idx] for k in keys}
    win = ~always[idx]
    mu_out = out["muT"].copy()
    sig_out = out["sigmaT"].copy()
    mu_out[win] = np.clip(mu_out[win], a.t0, a.t1)
    sig_out[win] = np.minimum(sig_out[win], a.sigma_max)
    out["muT"] = mu_out.astype(np.float32)
    out["sigmaT"] = sig_out.astype(np.float32)
    if "motion" in out:
        # 常显点的 μT 是哨兵值（-13.1），没有真实运动基准；保留 motion 会在
        # pos0 + motion*(t-μT) 里被哨兵偏移甩成长条。按语义清零（静态背景）。
        mo = out["motion"].copy()
        mo[always[idx]] = 0.0
        out["motion"] = mo

    N = len(out["pos0"])
    if a.n and a.n < N:
        sel = np.linspace(0, N - 1, a.n).astype(np.int64)
        out = {k: v[sel] for k, v in out.items()}
    meta = {
        "source": a.npz, "window": [a.t0, a.t1], "margin": a.margin,
        "sigma_max": a.sigma_max, "kept": int(N), "sampled": int(len(out["pos0"])),
        "muT_range": [float(out["muT"].min()), float(out["muT"].max())],
        "sigmaT_max": float(out["sigmaT"].max()),
        "always_visible": int(np.count_nonzero(always[idx])),
    }
    Path(a.out).parent.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(a.out, **out, meta=json.dumps(meta, ensure_ascii=False))
    print(json.dumps(meta, ensure_ascii=False))


if __name__ == "__main__":
    main()
