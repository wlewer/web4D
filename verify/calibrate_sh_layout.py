"""逆向 4DV 高清档 element sh（24×uchar f_rest）布局，用原厂 WASM 真值逐点对账。

真值来源：verify/fixtures/4dv-sh-truth-wedding.json
  raw  = parseSHData 的输入，每点 24 字节
  o1   = sh1to3Data 前 4*400 个 u32：[scale(f32), sh1, sh2, sh3] 每点
  o2   = sh4to7Data 前 4*400 个 u32：[sh4..sh7] 每点
判据：对 400 个点做相关矩阵，找到 24 个 raw 位置 → (8 系数 × 3 通道) 的最佳映射，
并对每个匹配做线性回归 coeff = a*raw + b，|a| 与残差应能揭示量化式。
"""
import json
import sys
from pathlib import Path

import numpy as np

TRUTH = Path(__file__).parent / "fixtures" / "4dv-sh-truth-wedding.json"


def unpack111011s(u):
    u = u.astype(np.uint32)
    x = ((u >> 21) & 0x7FF) / 2047.0 * 2.0 - 1.0
    y = ((u >> 11) & 0x3FF) / 1023.0 * 2.0 - 1.0
    z = (u & 0x7FF) / 2047.0 * 2.0 - 1.0
    return np.stack([x, y, z], axis=1)


def main():
    d = json.load(open(TRUTH, encoding="utf-8"))
    calls = d["truth"]["calls"]
    c = max(calls, key=lambda x: x["v"])
    v = c["v"]
    npnt = len(c["raw"]) // 24
    raw = np.array(c["raw"], np.float64).reshape(npnt, 24)
    o1 = np.array(c["o1"], np.float64).reshape(npnt, 4)  # scale bits + 3 words
    o2 = np.array(c["o2"], np.float64).reshape(npnt, 4)
    scale = o1[:, 0].astype(np.uint32).view(np.float32).astype(np.float64)
    b1 = np.concatenate([unpack111011s(o1[:, i].astype(np.uint32))[:, None, :] for i in (1, 2, 3)], axis=1)
    b2 = np.concatenate([unpack111011s(o2[:, i].astype(np.uint32))[:, None, :] for i in range(4)], axis=1)
    # shBands=2 时第 8 个系数（4DV sh7）存在 sh8to11Data 的「每点单字」位置
    o3 = np.array(c["o3"], np.float64).reshape(npnt, 4)[:, 0]
    b3 = unpack111011s(o3.astype(np.uint32))[:, None, :]
    coef_q = np.concatenate([b1, b2, b3], axis=1)      # [N, 8, 3] 量化值 [-1,1]
    coefs = coef_q * scale[:, None, None]              # 反乘每点 scale

    print(f"points={npnt} shBands={c['bands']} v={v}")
    print(f"scale: min={scale.min():.5f} p50={np.median(scale):.5f} max={scale.max():.5f}")
    print(f"quant: min={coef_q.min():.5f} max={coef_q.max():.5f} absmean={np.abs(coef_q).mean():.5f}")
    print(f"coefs: min={coefs.min():.5f} max={coefs.max():.5f} absmean={np.abs(coefs).mean():.5f}")

    flatY = coefs.reshape(npnt, 24)                    # 系数-通道展开（i*3+c）
    flatX = raw
    Xc = (flatX - flatX.mean(0)) / (flatX.std(0) + 1e-9)
    Yc = (flatY - flatY.mean(0)) / (flatY.std(0) + 1e-9)
    C = (Xc.T @ Yc) / npnt

    print("\n=== raw 位置 -> (coeff,channel) 最佳匹配 ===")
    print("coef i: 0..7 = SH1..SH8；通道 0=R 1=G 2=B")
    rows = []
    used = set()
    for j in range(24):
        order = np.argsort(-np.abs(C[j]))
        best = order[0]
        if best in used:
            best = next(k for k in order if k not in used)
        used.add(best)
        i, ch = divmod(int(best), 3)
        r = C[j, best]
        # 线性回归 y = a*x + b
        x = flatX[:, j]
        y = flatY[:, best]
        a, b = np.polyfit(x, y, 1)
        pred = a * x + b
        denom = np.abs(y).max() + 1e-9
        rel = float(np.median(np.abs(pred - y)) / denom)
        rows.append((j, i, ch, float(r), float(a), float(b), rel))
        print(f"raw[{j:2d}] -> coef{i + 1}(SH{i + 1}) ch{'RGB'[ch]}  corr={r:+.5f}  "
              f"a={a:+.6f} b={b:+.6f}  med_rel_resid={rel:.2e}")

    print("\n=== 假设检验：uchar 是否固定区间线性量化 ===")
    for j, i, ch, r, a, b, rel in rows[:24]:
        lo = (0 - b) / a if a else float("nan")
        hi = (255 - b) / a if a else float("nan")
        print(f"raw[{j:2d}] -> q in [{lo:+.3f}, {hi:+.3f}]  (a={a:+.6f})")

    # 阴性对照：打乱通道顺序后相关系数应显著下降
    perm = np.random.default_rng(0).permutation(24)
    Cp = (Xc.T @ Yc[:, perm]) / npnt
    print(f"\nnegative control: mean|corr| normal={np.abs(C).max(0).mean():.4f} "
          f"shuffled={np.abs(Cp).max(0).mean():.4f}")


if __name__ == "__main__":
    main()
