"""验证 SH 布局假设 A：channel-major，每通道 8 字节；coeff = byte*(8/255)-4。
并尝试用多种解包方式解释第 8 系数（sh8to11Data 单字）。
"""
import json
import numpy as np
from pathlib import Path

TRUTH = Path(__file__).parent / "fixtures" / "4dv-sh-truth-wedding.json"
S = 8.0 / 255.0


def unpack111011s(u):
    u = u.astype(np.uint32)
    return np.stack([((u >> 21) & 0x7FF) / 2047.0 * 2 - 1,
                     ((u >> 11) & 0x3FF) / 1023.0 * 2 - 1,
                     (u & 0x7FF) / 2047.0 * 2 - 1], axis=1)


def unpack101010s(u):
    u = u.astype(np.uint32)
    return np.stack([((u >> 20) & 0x3FF) / 1023.0 * 2 - 1,
                     ((u >> 10) & 0x3FF) / 1023.0 * 2 - 1,
                     (u & 0x3FF) / 1023.0 * 2 - 1], axis=1)


def corr(a, b):
    a = a - a.mean(); b = b - b.mean()
    return float((a @ b) / (np.linalg.norm(a) * np.linalg.norm(b) + 1e-12))


def main():
    d = json.load(open(TRUTH, encoding="utf-8"))
    c = max(d["truth"]["calls"], key=lambda x: x["v"])
    npnt = len(c["raw"]) // 24
    raw = np.array(c["raw"], np.float64).reshape(npnt, 24)
    o1 = np.array(c["o1"], np.float64).reshape(npnt, 4)
    o2 = np.array(c["o2"], np.float64).reshape(npnt, 4)
    o3 = np.array(c["o3"], np.float64).reshape(npnt, 4)[:, 0]
    scale = o1[:, 0].astype(np.uint32).view(np.float32).astype(np.float64)
    b1 = np.concatenate([unpack111011s(o1[:, i].astype(np.uint32))[:, None] for i in (1, 2, 3)], 1)
    b2 = np.concatenate([unpack111011s(o2[:, i].astype(np.uint32))[:, None] for i in range(4)], 1)
    Y = np.concatenate([b1, b2], 1) * scale[:, None, None]   # [N,7,3]
    X = raw * S - 4.0                                        # 假设 A

    print("=== 假设 A: byte = ch*8 + (k-1) ===")
    ok = 0
    for k in range(7):
        for ch in range(3):
            j = ch * 8 + k
            r = corr(X[:, j], Y[:, k, ch])
            rel = float(np.median(np.abs(X[:, j] - Y[:, k, ch])) / (np.abs(Y[:, k, ch]).max() + 1e-9))
            flag = "OK " if r > 0.999 else "BAD"
            if r > 0.999: ok += 1
            print(f"  {'RGB'[ch]} SH{k+1}  raw[{j:2d}]  corr={r:+.6f}  rel={rel:.2e}  {flag}")
    print(f"pass {ok}/21")

    print("\n=== 第 8 系数候选 ===")
    y8_a = unpack111011s(o3.astype(np.uint32)) * scale[:, None]
    y8_b = unpack101010s(o3.astype(np.uint32)) * scale[:, None]
    cands = {
        "11/10/11 * scale": y8_a,
        "10/10/10 * scale": y8_b,
        "11/10/11 raw": unpack111011s(o3.astype(np.uint32)),
        "10/10/10 raw": unpack101010s(o3.astype(np.uint32)),
    }
    for name, v in cands.items():
        cs = [corr(X[:, 7], v[:, 0]), corr(X[:, 15], v[:, 1]), corr(X[:, 23], v[:, 2])]
        print(f"  {name:18s} corr(R,G,B)=({cs[0]:+.4f},{cs[1]:+.4f},{cs[2]:+.4f})")

    # 直接对 o3 与 raw[7] 做逐位诊断：看 uchar 是否直接由某一位段线性映射
    print("\n=== raw[7] 与 o3 位段 ===")
    u = o3.astype(np.uint32)
    for name, seg in [("b31..21", (u >> 21) & 0x7FF), ("b20..10", (u >> 10) & 0x3FF),
                      ("b9..0", u & 0x3FF), ("b31..22", (u >> 22) & 0x3FF),
                      ("b21..12", (u >> 12) & 0x3FF), ("b11..2", (u >> 2) & 0x3FF),
                      ("b7..0", u & 0xFF), ("b15..8", (u >> 8) & 0xFF)]:
        print(f"  {name}  corr={corr(raw[:, 7].astype(float), seg.astype(float)):+.4f}")

    # 阴性对照：SH3 与错的 raw 位应低相关
    print("\nneg control: raw[0](R SH1) vs Y[SH3,R] corr =",
          f"{corr(X[:, 0], Y[:, 2, 0]):+.4f}")


if __name__ == "__main__":
    main()
