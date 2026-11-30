"""验收判据：把自研 .c.ply 解码器与「原厂 WASM 解码真值」逐点比对。

真值来源：verify/probe-4dv-truth.cjs 在浏览器里 hook 原厂解码 worker，
          抓 dataPosition / dataRotation / dataScale / dataColor / dataMotion / dataTime。
阴性对照：把任一关键常量改错（位段位移、除数、指数），本脚本必须变红。
"""
import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
import decode_4dv_ply as D

PLY = r"D:/HBuilderProjects/web4D/runtime/4dv/4dgs/demo/wedding/100w+sh0_v2/00.c.ply"
TRUTH = r"D:/HBuilderProjects/web4D/verify/fixtures/4dv-decode-truth.json"

f16 = lambda a: np.asarray(a, dtype=np.uint16).view(np.float16).astype(np.float64)


def rel(a, b):
    return float(np.median(np.abs(a - b) / np.maximum(np.abs(b), 1e-6)))


def main():
    t = json.load(open(TRUTH, encoding="utf-8"))["truth"]["snap"]
    ch, v, meta = D.read_ply(PLY)
    d = D.decode(PLY, sample=0)
    n = min(len(t["dataPosition"]["head"]) // 3,
            len(t["dataRotation"]["head"]) // 3,
            len(t["dataScale"]["head"]) // 3,
            len(t["dataColor"]["head"]) // 4,
            len(t["dataMotion"]["head"]) // 3,
            len(t["dataTime"]["head"]) // 3)
    print(f"truth samples: {n}   PLY verts: {meta['verts']}")
    print(f"dataPosition len / verts = {t['dataPosition']['length'] / meta['verts']:.4f}")

    tp = np.array(t["dataPosition"]["head"][: n * 3], np.float64).reshape(n, 3)
    tr = np.array(t["dataRotation"]["head"][: n * 3], np.float64).reshape(n, 3)
    tc = np.array(t["dataColor"]["head"][: n * 4], np.float64).reshape(-1, 4)[:n]
    tm = np.array(t["dataMotion"]["head"][: n * 3], np.float64).reshape(n, 3)
    tt = np.array(t["dataTime"]["head"][: n * 3], np.float64).reshape(n, 3)

    # position/rotation/scale/motion/time 均为 stride3；color 为 stride4(f16 RGBA)
    ts_f = f16(t["dataScale"]["head"][: n * 3]).reshape(n, 3)
    tc_f = f16(t["dataColor"]["head"][: n * 4]).reshape(-1, 4)[:n]

    checks = []

    def chk(name, got, want, tol=2e-4):
        e = rel(got[:n], want)
        ok = e < tol
        checks.append(ok)
        print(f"  {'PASS' if ok else 'FAIL'}  {name:28s} median_rel_err={e:.7f}")
        return ok

    print("\n=== 逐字段真值校准 ===")
    chk("position (xyz)", d["pos0"], tp, 2e-5)
    # 四元数允许全局符号等价（q 与 -q 是同一旋转）
    q_xyz = d["quat"][:, 1:4]
    e_plus = rel(q_xyz[:n], tr)
    e_minus = rel(-q_xyz[:n], tr)
    ok = min(e_plus, e_minus) < 2e-4
    checks.append(ok)
    print(f"  {'PASS' if ok else 'FAIL'}  {'rotation (xyz, ±q)':28s} "
          f"median_rel_err={min(e_plus, e_minus):.7f}")
    chk("scale (f16)", d["scale"], ts_f, 3e-3)
    chk("color SH DC (f16)", d["sh0"], tc_f[:, :3], 3e-3)
    chk("opacity (f16)", d["opacity"][:, None], tc_f[:, 3:4], 3e-3)
    chk("motion (xyz)", d["motion"], tm, 2e-3)
    chk("muT", d["muT"][:, None], tt[:, 0:1], 2e-4)
    chk("sigmaT = exp(logσT)", d["sigmaT"][:, None], tt[:, 1:2], 5e-3)

    print("\n=== 阴性对照（改错必须变红） ===")
    bad = D.unpack111011(v[:n, 0])
    e_bad = rel(np.stack([((v[:n, 0].astype(np.uint32) >> 20) & 0xFFF) / 4095.0,
                          ((v[:n, 0].astype(np.uint32) >> 10) & 0x3FF) / 1023.0,
                          (v[:n, 0].astype(np.uint32) & 0x3FF) / 1023.0], 1),
                (tp[:n] - ch[np.minimum(np.arange(n) // 256, len(ch) - 1), 0:3])
                / np.maximum(ch[np.minimum(np.arange(n) // 256, len(ch) - 1), 3:6]
                             - ch[np.minimum(np.arange(n) // 256, len(ch) - 1), 0:3], 1e-6))
    print(f"  {'PASS' if e_bad > 0.05 else 'FAIL'}  错位位段 → 误差必须显著增大: {e_bad:.5f}")
    checks.append(e_bad > 0.05)

    pt = v[:n, 5].astype(np.uint32)
    C = ch[np.minimum(np.arange(n) // 256, len(ch) - 1)]
    q_bad = ((pt >> 12) & 0x3FF) / 1023.0          # 旧的（错误）位移
    mut_bad = C[:, 26] + q_bad * (C[:, 27] - C[:, 26])
    e_bad2 = rel(mut_bad[:, None], tt[:, 0:1])
    print(f"  {'PASS' if e_bad2 > 0.05 else 'FAIL'}  muT 位移 11→12 → 误差必须显著增大: {e_bad2:.5f}")
    checks.append(e_bad2 > 0.05)

    ok_all = all(checks)
    print(f"\n=== RESULT: {sum(checks)}/{len(checks)} passed -> "
          f"{'ALL GREEN' if ok_all else 'RED'} ===")
    return 0 if ok_all else 1


if __name__ == "__main__":
    sys.exit(main())
