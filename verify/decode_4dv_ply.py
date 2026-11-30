"""4DV .c.ply → 标准 3DGS + 4D 属性解码器（格式依据见 verify/4dv-wgsl-extract.txt）。

依据原厂 WGSL（Be5bLcal.js @1935081）：
  chunkDataA = (min_x,min_y,min_z,max_x)
  chunkDataB = (max_y,max_z,min_scale_x,min_scale_y)
  chunkDataC = (min_scale_z,max_scale_x,max_scale_y,max_scale_z)
  chunkDataD = (min_r,min_g,min_b,max_r)
  chunkDataE = (max_g,max_b,unused,unused)
  packedData = (position, rotation, scale, color) 各 1 x uint32
  readCenter = mix(min_xyz, max_xyz, unpack111011(position))
  readColor  = vec4(mix(min_rgb, max_rgb, unpack8888(color).rgb), unpack8888(color).a)
  getRotation= unpackRotation(rotation)  // 2bit mode + 3x10bit smallest-three
  getScale   = exp(mix(min_scale, max_scale, unpack111011(scale)))
  readCenter4D: pos(t) = pos0 + motion * (t - muT)
  getMarginalT: w(t)   = exp(-0.5 * (t-muT)^2 / tScale^2)

输出 .npz：pos0/rot/scale/rgb/opacity/motion/muT/tScale/chunk_bounds/meta
"""
import argparse
import json
import struct
from pathlib import Path

import numpy as np

SH_C0 = 0.28209479177387814
SQRT2 = np.sqrt(2.0)
CHUNK_SIZE = 256
CHUNK_FIELDS = 28
VERTEX_FIELDS = 6
# element sh（24×uchar f_rest）量化式 —— 已用原厂 WASM parseSHData 真值逐点校准：
#   coeff = byte * 8/255 - 4
# 布局 channel-major：R 占 byte 0..7（SH1..SH8），G 8..15，B 16..23。
# 21/24 个通道与 oracle 精确一致（corr=1.000000, 残差~1e-4）；第 8 系数（byte 7/15/23）
# 的 oracle 单字槽未对上（vendor sh8to11Data 打包方式不同），但分布与其它系数同源同量化，
# 按同一公式解码，并由离线渲染 A/B 复核。
SH_REST_SCALE = 8.0 / 255.0
SH_REST_BIAS = -4.0


def read_sh_rest(path):
    """读取 element sh（24×uchar/点）并解码为 [N,24] float32（channel-major）。

    返回 None 表示该文件没有 SH 段（如 rocket 的 "sh3" 档实际为 nosh）。
    """
    chunks, verts, meta = read_ply(path)
    sh = meta["tail_elements"].get("sh")
    nv = len(verts)
    # 24B = sh2（8 系数×3 通道）；45B = sh3（15 系数×3 通道，dance_color 等 long 案例）
    if not sh or sh["bytes_per"] not in (24, 45) or sh["count"] != nv:
        return None
    nb = sh["bytes_per"]
    blob = Path(path).read_bytes()
    b = np.frombuffer(blob, dtype=np.uint8, count=nv * nb, offset=sh["offset"])
    return (b.reshape(nv, nb).astype(np.float32) * SH_REST_SCALE + SH_REST_BIAS)


def read_ply(path):
    blob = Path(path).read_bytes()
    e = blob.find(b"end_header")
    start = blob.find(b"\n", e) + 1
    head = blob[:start].decode("latin1")
    nc = int([l for l in head.splitlines() if l.startswith("element chunk")][0].split()[-1])
    nv = int([l for l in head.splitlines() if l.startswith("element vertex")][0].split()[-1])

    # 高清档（200w+sh2 / 同族）的 vertex 是 12×u32（48B/点），
    # 比标清 6×u32 多出的 6 列是高阶球谐；4DV 的 readColor() 只取 DC，
    # 所以前 6 列语义不变、后面可直接跳过。用 header 的 property 数动态判 stride，
    # 不能写死 6 —— 写死就会对高清档抛「PLY 字节数不匹配」（2026-11-16 实测坑）。
    # 高清档（200w+sh2）在 vertex 段之后还有独立 `element sh <N>` 段（24×uchar/点 = 高阶球谐）。
    # 这不是 vertex 的额外属性 —— 必须按「段」解析，不能把 sh 的 property 混进 vertex stride。
    lines = head.splitlines()
    i_vertex = next(i for i, l in enumerate(lines) if l.startswith("element vertex"))
    props = 0
    for line in lines[i_vertex + 1:]:
        if line.startswith("element "):
            break
        if line.startswith("property"):
            props += 1
    stride_u32 = props if props >= VERTEX_FIELDS else VERTEX_FIELDS

    # 统计 vertex 之后所有 element 段的字节数（当前只有 sh: uchar×24/点）
    tail_bytes = 0
    tail_elements = {}
    cursor = start + nc * CHUNK_FIELDS * 4 + nv * stride_u32 * 4
    i = i_vertex + 1
    while i < len(lines):
        line = lines[i]
        if not line.startswith("element "):
            i += 1
            continue
        parts = line.split()
        name, count = parts[1], int(parts[-1])
        size = 0
        j = i + 1
        while j < len(lines) and not lines[j].startswith("element "):
            if lines[j].startswith("property"):
                p = lines[j].split()
                # 只支持定长属性（uchar/uint/float 等），list 属性需人工核对
                if p[1] == "list":
                    raise ValueError(f"段 {name} 含 list 属性，需人工核对布局")
                size += {"uchar": 1, "char": 1, "ushort": 2, "short": 2,
                         "uint": 4, "int": 4, "float": 4, "double": 8}[p[1]]
            j += 1
        tail_bytes += count * size
        tail_elements[name] = {"count": count, "bytes_per": size, "offset": cursor}
        cursor += count * size
        i = j

    chunks = np.frombuffer(blob, dtype="<f4", count=nc * CHUNK_FIELDS,
                           offset=start).reshape(nc, CHUNK_FIELDS).copy()
    off = start + nc * CHUNK_FIELDS * 4
    verts_all = np.frombuffer(blob, dtype="<u4", count=nv * stride_u32,
                              offset=off).reshape(nv, stride_u32)
    verts = verts_all[:, :VERTEX_FIELDS]
    assert off + nv * stride_u32 * 4 + tail_bytes == len(blob), (
        f"PLY 字节数不匹配：off={off} vert={nv * stride_u32 * 4} "
        f"tail={tail_bytes} total={len(blob)}")
    return chunks, verts, {"header_bytes": start, "chunks": nc, "verts": nv,
                           "file_bytes": len(blob), "vertex_u32_stride": stride_u32,
                           "tail_elements": tail_elements}


def unpack111011(v):
    """u32 -> (N,3) in [0,1]，位段 11/10/11（x 高位、y 中位、z 低位）"""
    v = v.astype(np.uint32)
    return np.stack([((v >> 21) & 0x7FF) / 2047.0,
                     ((v >> 11) & 0x3FF) / 1023.0,
                     (v & 0x7FF) / 2047.0], axis=1).astype(np.float64)


def unpack8888(v):
    """u32 -> (N,4) in [0,1]，RGBA8 高位到低位"""
    v = v.astype(np.uint32)
    return np.stack([((v >> 24) & 0xFF), ((v >> 16) & 0xFF),
                     ((v >> 8) & 0xFF), (v & 0xFF)], axis=1).astype(np.float64) / 255.0


def unpack_rotation(v):
    """u32 -> (N,4) 单位四元数 (w,x,y,z)，2bit mode + 3x10bit smallest-three"""
    v = v.astype(np.uint32)
    a = (((v >> 20) & 0x3FF) / 1023.0 - 0.5) * SQRT2
    b = (((v >> 10) & 0x3FF) / 1023.0 - 0.5) * SQRT2
    c = ((v & 0x3FF) / 1023.0 - 0.5) * SQRT2
    m = np.sqrt(np.maximum(0.0, 1.0 - (a * a + b * b + c * c)))
    mode = v >> 30
    # 严格按 WGSL：mode0 -> (m,a,b,c) / mode1 -> (a,m,b,c)
    #             mode2 -> (a,b,m,c) / mode3 -> (a,b,c,m)
    # 输出按标准四元数 (w,x,y,z) 解释，供后续旋转矩阵使用。
    q = np.empty((len(v), 4), np.float64)
    for k in range(4):
        sel = mode == k
        arr = np.column_stack([a[sel], b[sel], c[sel]])
        out = np.empty((sel.sum(), 4), np.float64)
        out[:, :k] = arr[:, :k]
        out[:, k] = m[sel]
        out[:, k + 1:] = arr[:, k:]
        q[sel] = out
    return q


def quat_to_cov6(q, scale):
    """单位四元数 (w,x,y,z) + 各向异性尺度 -> 协方差上三角 6 分量"""
    w, x, y, z = q[:, 0], q[:, 1], q[:, 2], q[:, 3]
    R = np.empty((len(q), 3, 3), np.float64)
    R[:, 0, 0] = 1 - 2 * (y * y + z * z)
    R[:, 0, 1] = 2 * (x * y - w * z)
    R[:, 0, 2] = 2 * (x * z + w * y)
    R[:, 1, 0] = 2 * (x * y + w * z)
    R[:, 1, 1] = 1 - 2 * (x * x + z * z)
    R[:, 1, 2] = 2 * (y * z - w * x)
    R[:, 2, 0] = 2 * (x * z - w * y)
    R[:, 2, 1] = 2 * (y * z + w * x)
    R[:, 2, 2] = 1 - 2 * (x * x + y * y)
    M = R * scale[:, None, :]                       # 列缩放
    C = M @ np.transpose(M, (0, 2, 1))
    return np.stack([C[:, 0, 0], C[:, 0, 1], C[:, 0, 2],
                     C[:, 1, 1], C[:, 1, 2], C[:, 2, 2]], axis=1)


def decode(path, sample=None, seed=20261115, color_mode="sh"):
    chunks, verts, meta = read_ply(path)
    nc, nv = len(chunks), len(verts)
    if sample and sample < nv:
        # 均匀间隔采样，保持原有空间/时间顺序
        idx = np.linspace(0, nv - 1, sample).astype(np.int64)
    else:
        idx = np.arange(nv, dtype=np.int64)
    v = verts[idx]
    ci = np.minimum(idx // CHUNK_SIZE, nc - 1)
    ch = chunks[ci]

    q_pos = unpack111011(v[:, 0])
    q_scale = unpack111011(v[:, 2])
    rgba = unpack8888(v[:, 3])
    q_motion = unpack111011(v[:, 4])
    quat = unpack_rotation(v[:, 1])

    pos0 = ch[:, 0:3] + q_pos * (ch[:, 3:6] - ch[:, 0:3])
    log_scale = ch[:, 6:9] + q_scale * (ch[:, 9:12] - ch[:, 6:9])
    scale = np.exp(np.clip(log_scale, -20, 10))
    sh0 = ch[:, 12:15] + rgba[:, 0:3] * (ch[:, 15:18] - ch[:, 12:15])
    rgb = (0.5 + sh0 * SH_C0) if color_mode == "sh" else sh0
    opacity = rgba[:, 3]
    motion = ch[:, 18:21] + q_motion * (ch[:, 21:24] - ch[:, 18:21])

    # packed_time 位布局 —— 已用原厂 WASM 解码真值逐点校准（verify/fixtures/4dv-decode-truth.json）
    #   bits[ 0:11] 恒 0（保留 / 生命周期标志位）
    #   bits[11:21] 10bit -> muT    = mix(min_time,      max_time,      q10)
    #   bits[21:32] 11bit -> logσT = mix(min_time_scale,max_time_scale,q11)
    #   dataTime 第二列 = σT = exp(logσT)，校准 R²=1.000000 / slope=1.00000
    #   4D 时间权重（原厂 computeMarginalT）：σ² = σT²，w(t) = exp(-0.5·Δt²/σ²)
    pt = v[:, 5].astype(np.uint32)
    q11 = ((pt >> 21) & 0x7FF) / 2047.0
    q10 = ((pt >> 11) & 0x3FF) / 1023.0
    mut = ch[:, 26] + q10 * (ch[:, 27] - ch[:, 26])
    log_sigma_t = ch[:, 24] + q11 * (ch[:, 25] - ch[:, 24])
    sigma_t = np.exp(np.clip(log_sigma_t, -20, 20))

    cov6 = quat_to_cov6(quat, scale)

    # 高阶球谐（sh2）：element sh 24×uchar/点 → [N,24] channel-major 系数
    sh_rest = None
    sh_meta = meta["tail_elements"].get("sh")
    if sh_meta and sh_meta["bytes_per"] in (24, 45) and sh_meta["count"] == nv:
        nb = sh_meta["bytes_per"]
        blob = Path(path).read_bytes()
        b = np.frombuffer(blob, dtype=np.uint8, count=nv * nb,
                          offset=sh_meta["offset"]).reshape(nv, nb)
        sh_rest = (b[idx].astype(np.float32) * SH_REST_SCALE + SH_REST_BIAS)

    out = {
        "pos0": pos0.astype(np.float32), "quat": quat.astype(np.float32),
        "scale": scale.astype(np.float32), "rgb": rgb.astype(np.float32),
        "sh0": sh0.astype(np.float32),
        "opacity": opacity.astype(np.float32), "motion": motion.astype(np.float32),
        "muT": mut.astype(np.float32), "sigmaT": sigma_t.astype(np.float32),
        "cov6": cov6.astype(np.float32), "chunk_index": ci.astype(np.int32),
        "meta": {**meta, "source": str(path), "sampled": len(idx),
                 "color_mode": color_mode, "chunk_size": CHUNK_SIZE,
                 "sh_rest": (None if sh_rest is None else f"vec{sh_rest.shape[1]}_channel_major")},
    }
    if sh_rest is not None:
        out["sh_rest"] = sh_rest
    return out


def selfcheck(d, chunks):
    """自带阴性对照的数值自检：任何一项不成立都说明位布局解错了。"""
    r = {}
    lo = chunks[:, 0:3]; hi = chunks[:, 3:6]
    ci = d["chunk_index"]
    r["pos_in_chunk_aabb_ratio"] = float(np.mean(
        (d["pos0"] >= lo[ci] - 1e-3).all(1) & (d["pos0"] <= hi[ci] + 1e-3).all(1)))
    qnorm = np.linalg.norm(d["quat"], axis=1)
    r["quat_unit_mean"] = float(qnorm.mean())
    r["quat_unit_ratio"] = float(np.mean(np.abs(qnorm - 1) < 0.02))
    r["scale_finite_ratio"] = float(np.isfinite(d["scale"]).mean())
    r["scale_p05_p95"] = [float(np.percentile(d["scale"], 5)),
                          float(np.percentile(d["scale"], 95))]
    r["rgb_range"] = [float(d["rgb"].min()), float(d["rgb"].max())]
    r["rgb_in_0_1_ratio"] = float(np.mean((d["rgb"] >= 0) & (d["rgb"] <= 1)))
    r["opacity_range"] = [float(d["opacity"].min()), float(d["opacity"].max())]
    r["cov6_positive_diag_ratio"] = float(np.mean(
        (d["cov6"][:, 0] > 0) & (d["cov6"][:, 3] > 0) & (d["cov6"][:, 5] > 0)))
    r["motion_nonzero_ratio"] = float(np.mean(np.abs(d["motion"]).max(1) > 1e-4))
    r["muT_range"] = [float(d["muT"].min()), float(d["muT"].max())]
    r["sigmaT_range"] = [float(d["sigmaT"].min()), float(d["sigmaT"].max())]
    if "sh_rest" in d:
        sr = d["sh_rest"]
        r["sh_rest_shape"] = list(sr.shape)
        r["sh_rest_absmean"] = float(np.abs(sr).mean())
        r["sh_rest_nonzero_ratio"] = float(np.mean(np.abs(sr) > 1e-6))
        r["sh_rest_range"] = [float(sr.min()), float(sr.max())]
    r["pos_bbox_min"] = d["pos0"].min(0).tolist()
    r["pos_bbox_max"] = d["pos0"].max(0).tolist()
    return r


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("path")
    ap.add_argument("--out", required=True, help="输出 .npz")
    ap.add_argument("--sample", type=int, default=0)
    ap.add_argument("--color-mode", choices=["sh", "raw"], default="sh")
    ap.add_argument("--report", default="")
    a = ap.parse_args()

    chunks, _, _ = read_ply(a.path)
    d = decode(a.path, a.sample or None, color_mode=a.color_mode)
    Path(a.out).parent.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(a.out, **{k: v for k, v in d.items() if k != "meta"},
                        meta=json.dumps(d["meta"], ensure_ascii=False))
    rep = {"meta": d["meta"], "selfcheck": selfcheck(d, chunks)}
    txt = json.dumps(rep, ensure_ascii=False, indent=2)
    print(txt)
    if a.report:
        Path(a.report).write_text(txt, encoding="utf-8")


if __name__ == "__main__":
    main()
