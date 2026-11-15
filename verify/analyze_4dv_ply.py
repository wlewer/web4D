"""4DV .c.ply 压缩 4DGS 格式分析器（只读，产出统计与位布局证据）。

用法：python analyze_4dv_ply.py <file.c.ply> [--sample 200000]

依据 PLY 头：
  element chunk  <N> : 28 x float32 (min/max of x,y,z / scale / rgb / motion / time_scale / time)
  element vertex <M> : 6 x uint32 (packed_position/rotation/scale/color/motion/time)
"""
import argparse
import os
import struct
import numpy as np

CHUNK_FIELDS = 28
VERTEX_FIELDS = 6


def parse_header(data):
    end = data.find(b"end_header")
    nl = data.find(b"\n", end)
    start = nl + 1
    head = data[:start].decode("latin1")
    n_chunk = int([l for l in head.splitlines() if l.startswith("element chunk")][0].split()[-1])
    n_vertex = int([l for l in head.splitlines() if l.startswith("element vertex")][0].split()[-1])
    return start, n_chunk, n_vertex


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("path")
    ap.add_argument("--sample", type=int, default=200000)
    a = ap.parse_args()

    size = os.path.getsize(a.path)
    with open(a.path, "rb") as f:
        blob = f.read()
    start, nc, nv = parse_header(blob)
    chunk_bytes = nc * CHUNK_FIELDS * 4
    vertex_bytes = nv * VERTEX_FIELDS * 4
    print(f"file      : {a.path}")
    print(f"size      : {size}")
    print(f"header    : {start}  (end_header+newline)")
    print(f"chunk     : {nc} x 28 f32 = {chunk_bytes}")
    print(f"vertex    : {nv} x 6 u32 = {vertex_bytes}")
    print(f"sum       : {start + chunk_bytes + vertex_bytes}  "
          f"{'OK' if start + chunk_bytes + vertex_bytes == size else 'MISMATCH'}")

    chunks = np.frombuffer(blob, dtype="<f4", count=nc * CHUNK_FIELDS,
                           offset=start).reshape(nc, CHUNK_FIELDS)
    voff = start + chunk_bytes
    n = min(nv, a.sample)
    verts = np.frombuffer(blob, dtype="<u4", count=n * VERTEX_FIELDS,
                          offset=voff).reshape(n, VERTEX_FIELDS)

    names = ["min_x", "min_y", "min_z", "max_x", "max_y", "max_z",
             "min_sx", "min_sy", "min_sz", "max_sx", "max_sy", "max_sz",
             "min_r", "min_g", "min_b", "max_r", "max_g", "max_b",
             "min_mx", "min_my", "min_mz", "max_mx", "max_my", "max_mz",
             "min_ts", "max_ts", "min_t", "max_t"]
    print("\n=== chunk AABB 前 3 个 ===")
    for i in range(3):
        print(f" chunk[{i}] " + " ".join(f"{k}={v:.5f}" for k, v in zip(names, chunks[i])))

    print("\n=== chunk 全局范围 ===")
    for i, nm in enumerate(names):
        col = chunks[:, i]
        print(f" {nm:8s} min={np.nanmin(col):12.5f} max={np.nanmax(col):12.5f} "
              f"finite={np.isfinite(col).mean()*100:.1f}%")

    print("\n=== vertex 前 6 个（6 x u32 hex / dec） ===")
    for i in range(6):
        print(f" v[{i}] " + " ".join(f"0x{v:08x}" for v in verts[i]))

    print("\n=== 各 packed 字段的位分布（每 bit 的置位率） ===")
    fn = ["packed_position", "packed_rotation", "packed_scale",
          "packed_color", "packed_motion", "packed_time"]
    for j, name in enumerate(fn):
        col = verts[:, j].astype(np.uint64)
        bits = np.array([((col >> b) & 1).mean() for b in range(32)])
        # 按 8bit 分组展示置位率
        groups = " ".join(f"{bits[b:b+8].mean():.3f}" for b in range(0, 32, 8))
        zero_hi = next((b for b in range(31, -1, -1) if bits[b] > 0), -1) + 1
        print(f" {name:16s} byte0..3={groups}  highest_used_bit={zero_hi}")
        print(f"   bits: " + "".join("1" if x > 0.001 else "0" for x in bits))

    print("\n=== 猜测常见位段（10/10/10 + 2、11/10/11、8/8/8/8） ===")
    for j, name in enumerate(fn):
        col = verts[:, j]
        segs = {
            "11|10|11|1": [((col >> 0) & 0x7FF), ((col >> 11) & 0x3FF),
                           ((col >> 21) & 0x7FF)],
            "10|10|10|2": [((col >> 0) & 0x3FF), ((col >> 10) & 0x3FF),
                           ((col >> 20) & 0x3FF)],
            "8|8|8|8": [((col >> 0) & 0xFF), ((col >> 8) & 0xFF),
                        ((col >> 16) & 0xFF), ((col >> 24) & 0xFF)],
        }
        print(f" {name}:")
        for label, parts in segs.items():
            rng = " ".join(f"[{int(p.min())},{int(p.max())}]" for p in parts)
            print(f"   {label:12s} {rng}")


if __name__ == "__main__":
    main()
