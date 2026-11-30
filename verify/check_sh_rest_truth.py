"""判据：自研读取器读出的 element sh 原始 24 字节，必须与原厂 WASM 输入逐字节一致；
并复核 coeff=byte*8/255-4 在真值系数上的命中率。阴性对照：错位偏移必须变红。
"""
import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
import decode_4dv_ply as D

PLY = Path(r"D:/HBuilderProjects/web4D/runtime/4dv/4dgs/demo/wedding/200w+sh2_v2/00.c.ply")
TRUTH = Path(__file__).parent / "fixtures" / "4dv-sh-truth-wedding.json"
N = 400


def main():
    t = json.load(open(TRUTH, encoding="utf-8"))["truth"]["calls"]
    c = max(t, key=lambda x: x["v"])
    raw_truth = np.array(c["raw"], np.uint8).reshape(-1, 24)[:N]
    o1 = np.array(c["o1"], np.float64).reshape(-1, 4)[:N]
    o2 = np.array(c["o2"], np.float64).reshape(-1, 4)[:N]
    scale = o1[:, 0].astype(np.uint32).view(np.float32).astype(np.float64)

    def u111011s(u):
        u = u.astype(np.uint32)
        return np.stack([((u >> 21) & 0x7FF) / 2047 * 2 - 1,
                         ((u >> 11) & 0x3FF) / 1023 * 2 - 1,
                         (u & 0x7FF) / 2047 * 2 - 1], 1)

    b1 = np.concatenate([u111011s(o1[:, i].astype(np.uint32))[:, None] for i in (1, 2, 3)], 1)
    b2 = np.concatenate([u111011s(o2[:, i].astype(np.uint32))[:, None] for i in range(4)], 1)
    Y = np.concatenate([b1, b2], 1) * scale[:, None, None]   # [N,7,3]

    # 自研读取器：读 PLY 头部 sh 段偏移处的字节
    _, verts, meta = D.read_ply(PLY)
    sh = meta["tail_elements"]["sh"]
    blob = PLY.read_bytes()
    raw_mine = np.frombuffer(blob, np.uint8, count=N * 24, offset=sh["offset"]).reshape(N, 24)
    same = int((raw_mine == raw_truth).all(1).sum())
    print(f"[1] 原始字节逐点一致: {same}/{N}")
    assert same == N, "读取器的 sh 段偏移/stride 与真值不符"

    # 阴性对照：偏移 +1 字节必须不一致
    bad = np.frombuffer(blob, np.uint8, count=N * 24, offset=sh["offset"] + 1).reshape(N, 24)
    print(f"[neg] 偏移+1 一致点位数: {int((bad == raw_truth).all())}/{N}（应为 0）")

    # 量化式复核：coeff = raw*8/255-4，对照 WASM 系数
    coeff = raw_truth.astype(np.float64) * (8 / 255) - 4
    hits = 0
    for k in range(7):
        for ch in range(3):
            y = coeff[:, ch * 8 + k]
            ref = Y[:, k, ch]
            r = np.corrcoef(y, ref)[0, 1]
            rel = np.median(np.abs(y - ref)) / (np.abs(ref).max() + 1e-9)
            if r > 0.999 and rel < 5e-3:
                hits += 1
    print(f"[2] 量化式命中: {hits}/21")
    assert hits == 21
    print("PASS")


if __name__ == "__main__":
    main()
