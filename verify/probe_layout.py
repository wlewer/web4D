"""用「chunk AABB 回算」硬判据反推 4DV .c.ply 的 packed 位布局。

原理：PLY 头里每个 chunk 的 min/max 就是从该 chunk 的 256 个 splat 真实统计出来的。
若位布局猜对，解码后重新统计每 chunk 的 min/max 必须与头部高度吻合；猜错则完全不吻合。
这是自带阴性对照的验证：把位段改错一位，吻合度必须崩掉。
"""
import os
import numpy as np

CHUNK_FIELDS = 28
VERTEX_FIELDS = 6
CHUNK_SIZE = 256


def load(path):
    blob = open(path, "rb").read()
    e = blob.find(b"end_header")
    start = blob.find(b"\n", e) + 1
    head = blob[:start].decode("latin1")
    nc = int([l for l in head.splitlines() if l.startswith("element chunk")][0].split()[-1])
    nv = int([l for l in head.splitlines() if l.startswith("element vertex")][0].split()[-1])
    chunks = np.frombuffer(blob, dtype="<f4", count=nc * CHUNK_FIELDS,
                           offset=start).reshape(nc, CHUNK_FIELDS).copy()
    off = start + nc * CHUNK_FIELDS * 4
    verts = np.frombuffer(blob, dtype="<u4", count=nv * VERTEX_FIELDS,
                          offset=off).reshape(nv, VERTEX_FIELDS)
    return chunks, verts


LAYOUTS = {
    # name: (shifts, masks, divisors)
    "11/10/11 x21 y11 z0": ((21, 11, 0), (0x7FF, 0x3FF, 0x7FF), (2047., 1023., 2047.)),
    "11/11/10 x21 y10 z0": ((21, 10, 0), (0x7FF, 0x7FF, 0x3FF), (2047., 2047., 1023.)),
    "10/10/10 x20 y10 z0": ((20, 10, 0), (0x3FF, 0x3FF, 0x3FF), (1023., 1023., 1023.)),
    "10/10/10 x22 y12 z2": ((22, 12, 2), (0x3FF, 0x3FF, 0x3FF), (1023., 1023., 1023.)),
    "8/8/8 x24 y16 z8": ((24, 16, 8), (0xFF, 0xFF, 0xFF), (255., 255., 255.)),
    "8/8/8 x16 y8 z0": ((16, 8, 0), (0xFF, 0xFF, 0xFF), (255., 255., 255.)),
}


def unpack(v, layout):
    shifts, masks, divs = layout
    out = np.empty((len(v), 3), np.float64)
    for k in range(3):
        out[:, k] = ((v >> shifts[k]) & masks[k]).astype(np.float64) / divs[k]
    return out


def chunk_of(verts, nc, nv):
    return np.minimum(np.arange(nv) // CHUNK_SIZE, nc - 1)


def score(q, chunks, ci, axis_min, axis_max, field):
    """q: (N,3) 归一化值；返回每 chunk 解出 min/max 与头部 min/max 的误差中位数"""
    lo = chunks[:, axis_min + field * 0: axis_min + 3] if False else None
    mn = chunks[:, axis_min:axis_min + 3].astype(np.float64)
    mx = chunks[:, axis_max:axis_max + 3].astype(np.float64)
    val = mn[ci] + q * (mx[ci] - mn[ci])
    ok = np.isfinite(val).all(axis=1) & (np.abs(mx[ci] - mn[ci]).max(axis=1) > 1e-6)
    # 逐 chunk 统计
    errs = []
    for c in range(0, min(len(chunks), 400)):
        sel = (ci == c) & ok
        if sel.sum() < 200:
            continue
        v = val[sel]
        d = mx[c] - mn[c]
        with np.errstate(divide="ignore", invalid="ignore"):
            rel = np.where(np.abs(d) > 1e-6,
                           np.abs(np.vstack([v.min(0) - mn[c], v.max(0) - mx[c]])) / np.abs(d),
                           0.)
        errs.append(np.nanmedian(rel))
    return float(np.median(errs)) if errs else 9.99, ok.mean()


def main():
    import sys
    p = sys.argv[1] if len(sys.argv) > 1 else \
        r"D:/HBuilderProjects/web4D/runtime/4dv/4dgs/demo/rocket/40w+sh0/02.c.ply"
    chunks, verts = load(p)
    nc, nv = len(chunks), len(verts)
    ci = chunk_of(verts, nc, nv)
    print(f"file={os.path.basename(p)} chunks={nc} verts={nv} "
          f"verts/chunk={nv/nc:.4f}  (assumed {CHUNK_SIZE})")

    targets = [
        ("packed_position", 0, 0, 3),
        ("packed_scale", 2, 6, 9),
        ("packed_color", 3, 12, 15),
        ("packed_motion", 4, 18, 21),
    ]
    for name, vidx, amin, amax in targets:
        print(f"\n=== {name} (vertex[{vidx}]) vs chunk[{amin}:{amax}] ===")
        res = []
        for lname, lay in LAYOUTS.items():
            q = unpack(verts[:, vidx], lay)
            med, okr = score(q, chunks, ci, amin, amax, 0)
            res.append((med, lname))
            print(f"  {lname:24s} median_rel_err={med:.5f}  valid={okr:.3f}")
        res.sort()
        print(f"  --> BEST: {res[0][1]} ({res[0][0]:.5f})")

    print("\n=== packed_rotation 四元数约束检验（unpack111011s） ===")
    shifts, masks, divs = LAYOUTS["11/10/11 x21 y11 z0"]
    v = verts[:, 1]
    q = np.empty((len(v), 3))
    for k in range(3):
        q[:, k] = ((v >> shifts[k]) & masks[k]) / divs[k] * 2.0 - 1.0
    d = (q * q).sum(1)
    print(f"  |xyz|^2 <= 1 : {(d <= 1.0 + 1e-6).mean()*100:.2f}%   "
          f"mean={d.mean():.4f} median={np.median(d):.4f} max={d.max():.4f}")
    for lname, lay in LAYOUTS.items():
        qq = unpack(v, lay) * 2 - 1
        dd = (qq * qq).sum(1)
        print(f"  {lname:24s} |xyz|^2<=1 : {(dd <= 1.0+1e-6).mean()*100:.2f}%  mean={dd.mean():.4f}")

    print("\n=== packed_time 位段统计（全量） ===")
    t = verts[:, 5]
    print("  low12 all zero :", bool((t & 0xFFF).max() == 0))
    for s, m, label in [(0, 0xFFF, "bits0-11"), (12, 0x3FF, "bits12-21"),
                        (22, 0x3FF, "bits22-31"), (12, 0xFFFFF, "bits12-31")]:
        seg = (t >> s) & m
        print(f"  {label:10s} min={seg.min():8d} max={seg.max():8d} "
              f"unique={len(np.unique(seg)):8d}")


if __name__ == "__main__":
    main()
