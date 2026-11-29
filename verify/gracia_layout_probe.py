"""Gracia 私有流 GPU 缓冲取证分析（配合 gracia_gpu_capture.cjs 产物）。

结论性事实（2026-11-29）：
- chunk = 'SANT' + 私有头；无 ply/gzip/zstd/lz4/SPZ/SOG 等标准容器签名；
- 属性在 GPU 端由 WASM 解压；CPU 侧无公开解码 API（WASM 导出仅 emwgpu* / _main / _malloc）；
- 解压后的属性是 u16 量化 + 分页/环形缓冲（强制 COPY_SRC 读回 58MB 取证），
  旋转候选为 4×f16（2MB 缓冲中 ~24% 范数≈1）。
用法： .venv/Scripts/python.exe verify/gracia_layout_probe.py verify/out/gracia-capture/<id8>
"""
import sys, glob, os
import numpy as np

root = sys.argv[1] if len(sys.argv) > 1 else 'verify/out/gracia-capture/784c5fd3'
for f in sorted(glob.glob(os.path.join(root, 'buf-*.bin'))):
    b = open(f, 'rb').read()
    a16 = np.frombuffer(b, dtype='<f2'); a32 = np.frombuffer(b, dtype='<f4')
    nz = float((np.abs(a16) > 0).mean())
    q = a16[:len(a16)//4*4].reshape(-1, 4).astype(np.float32)
    qn = np.linalg.norm(q, axis=1)
    print(f"{os.path.basename(f):28s} {len(b)//1048576:3d}MB  nonzero={nz:.2f}  "
          f"quat|n|∈[0.7,1.3]={float(((qn>0.7)&(qn<1.3)).mean()):.2f}")
