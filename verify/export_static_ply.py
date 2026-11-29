"""把真实 4DV 解码结果导出为**标准 3DGS PLY**（Inria 布局），用于静态 3DGS 真机验收。

映射（与 4dgs-viewer/src/io/ply_loader.ts 对齐）：
  opacity 存 logit(p)、scale 存 log(s)、rot_0..3 = (w,x,y,z)
  f_dc = (sh0-0.5)/SH_C0（与 make_real4dgs_onnx 同式，保证引擎观感一致）
  f_rest_* = element sh 的 channel-major 系数（已验证 coeff=byte*8/255-4）
"""
import argparse
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
import decode_4dv_ply as D

SH_C0 = 0.28209479177387814


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--npz", required=True)
    ap.add_argument("--ply", required=True, help="源 .c.ply（用于读 element sh）")
    ap.add_argument("--out", required=True)
    ap.add_argument("--n", type=int, default=100000)
    a = ap.parse_args()

    d = np.load(a.npz)
    N = len(d["pos0"])
    idx = np.linspace(0, N - 1, min(a.n, N)).astype(np.int64)
    pos = d["pos0"][idx].astype(np.float64)
    scale = np.log(np.maximum(d["scale"][idx].astype(np.float64), 1e-12))
    quat = d["quat"][idx].astype(np.float64)          # (w,x,y,z)
    op = np.clip(d["opacity"][idx].astype(np.float64), 1e-4, 1 - 1e-4)
    op_logit = np.log(op / (1 - op))
    dc = (d["sh0"][idx].astype(np.float64) - 0.5) / SH_C0
    sh = D.read_sh_rest(a.ply)
    if sh is None:
        raise SystemExit("源 PLY 没有 element sh")
    rest = sh[idx].astype(np.float64)
    K = rest.shape[1] // 3

    props = ["x", "y", "z", "nx", "ny", "nz"]
    props += [f"f_dc_{i}" for i in range(3)]
    props += [f"f_rest_{i}" for i in range(rest.shape[1])]
    props += ["opacity", "scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3"]
    header = ["ply", "format binary_little_endian 1.0", f"element vertex {len(idx)}"]
    header += [f"property float {p}" for p in props]
    header.append("end_header")

    rows = np.zeros((len(idx), len(props)), np.float32)
    rows[:, 0:3] = pos
    rows[:, 6:9] = dc
    # 交错表：先按系数交织再由 loader 还原 channel-major
    inter = np.transpose(rest.reshape(len(idx), 3, K), (0, 2, 1)).reshape(len(idx), -1)
    rows[:, 9:9 + rest.shape[1]] = inter
    o = 9 + rest.shape[1]
    rows[:, o] = op_logit
    rows[:, o + 1:o + 4] = scale
    rows[:, o + 4:o + 8] = quat                       # (w,x,y,z)

    out = Path(a.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    with out.open("wb") as f:
        f.write(("\n".join(header) + "\n").encode("ascii"))
        f.write(rows.astype("<f4").tobytes())
    print(f"wrote {out}  N={len(idx)}  props={len(props)}  sh_coeffs={K}  {out.stat().st_size/1048576:.1f}MB")


if __name__ == "__main__":
    main()
