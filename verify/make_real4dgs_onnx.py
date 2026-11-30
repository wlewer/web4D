"""把 4DV 真实 .c.ply 解码结果转成自有渲染器（engine / Visionary）的
「Gaussian Generator」ONNX 契约 —— 实现跨引擎互通，不再依赖原厂播放器。

契约（与 vendors/Visionary/src/ONNX/onnx_gpu_io.ts 对齐）：
  time          float32[1]  归一化时间 0..1
  gaussian_f16  float16[N,10]  [px,py,pz,opacity, m00,m01,m02,m11,m12,m22]
  color_sh      float16[N,48]  SH 系数（前 3 项 = DC）
  num_points    int32[1]

4D 语义完全照抄原厂 WGSL（verify/4dv-wgsl-extract.txt）：
  pos(t)     = pos0 + motion * (t - muT)
  opacity(t) = base_opacity * exp(-0.5 * (t - muT)^2 / sigma2)
  sigma2     = sigmaT²，其中 sigmaT = exp(mix(min_time_scale, max_time_scale,
                 packed_time.bits[21:32]/2047))
  muT        = mix(min_time, max_time, packed_time.bits[11:21]/1023)

用法：
  python decode_4dv_ply.py <xx.c.ply> --out real.npz --sample 40000
  python make_real4dgs_onnx.py --npz real.npz --out real4dgs.onnx --span 8
"""
import argparse
import json
from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

import decode_4dv_ply as D

SH_C0 = 0.28209479177387814


def f32(name, arr):
    return numpy_helper.from_array(np.asarray(arr, dtype=np.float32), name=name)


def normalize(d, mode="robust", clip_pct=1.0, focus=0.0,
              world_center=None, world_extent=0.0):
    """把真实世界坐标映射到自有渲染器相机 [0,1.2,4.2] 可见的 [-1,1] 量级。

    focus>0：以中位数为中心、IQR×(focus/2) 为半宽定义「人物主体」bbox。
    真实 wedding 资产里人物只占 p1..p99 场景的 ~1/9，
    若按全场景归一化，人物会被压成画面中央一小团（实测缺陷）。

    world_center/world_extent>0：直接用**原厂播放器 settings.json 的相机取景**做归一化。
    4DV 的 rocket 资产是原始世界坐标（bbox ~8858 单位），而原厂 cameraAnim 是
    position[0,40,120] -> target[0,40,0] @ fov50，即"视野高度 = 2*120*tan(25°) ≈ 112 单位"。
    若按全场景 bbox 归一化，火箭塔（~74 单位高）会被压成 8858 中的 1/80，糊成一片（实测缺陷）。
    """
    P = d["pos0"].astype(np.float64)
    if world_extent > 0:
        center = (np.asarray(world_center, dtype=np.float64)
                  if world_center is not None else (P.min(0) + P.max(0)) / 2.0)
        half = world_extent / 2.0
        lo, hi = center - half, center + half
    elif focus > 0:
        q25, q50, q75 = (np.percentile(P, p, axis=0) for p in (25, 50, 75))
        half = (q75 - q25) * focus / 2.0
        lo, hi = q50 - half, q50 + half
    elif mode == "robust":
        lo = np.percentile(P, clip_pct, axis=0)
        hi = np.percentile(P, 100 - clip_pct, axis=0)
    else:
        lo, hi = P.min(0), P.max(0)
    center = (lo + hi) / 2.0
    extent = float(np.max(hi - lo))
    s = 2.0 / max(extent, 1e-6)
    tag = "world-camera" if world_extent > 0 else ("focus" if focus > 0 else mode)
    return center, s, lo, hi, {"mode": tag,
                              "focus": focus, "clip_pct": clip_pct,
                              "world_center": (center.tolist() if world_extent > 0 else None),
                              "world_extent": (world_extent or None),
                              "bbox_lo": lo.tolist(), "bbox_hi": hi.tolist(),
                              "extent": extent, "scale": s, "center": center.tolist()}


def pack_motion_u32(motion, muT, sigmaT):
    """把运动学参数 pack 成 GPU 侧布局：每点 3 个 u32 = 12B

        word0 = pack2x16(motion.x, motion.y)
        word1 = pack2x16(motion.z, muT)
        word2 = pack2x16(sigmaT, 0)

    与 preprocess.wgsl 的 read_motion_kinematics() 一一对应。
    f16 上限 65504，sigmaT 会被钳到 6e4（仍表示「几乎恒活跃」）。
    """
    N = len(motion)
    def p2(a, b):
        hi = np.asarray(a, np.float16).view(np.uint16).astype(np.uint32)
        lo = np.asarray(b, np.float16).view(np.uint16).astype(np.uint32)
        return hi | (lo << 16)
    out = np.zeros((N, 3), np.uint32)
    out[:, 0] = p2(motion[:, 0], motion[:, 1])
    out[:, 1] = p2(motion[:, 2], muT)
    out[:, 2] = p2(np.clip(sigmaT, 0.0, 6.0e4), np.zeros(N))
    return out


def build(npz_path, n, span, t_start, mode, out, sigma_clamp=0.0,
          max_scale=0.05, clip_pos=True, focus=0.0, dt_clamp=0.2,
          opacity_gain=1.0, world_center=None, world_extent=0.0,
          zero_motion=False, motion_clip_pct=0.0,
          native4d=False, motion_out="", cov_floor=2e-8, sh_source="auto",
          const_visible=False, compact_color=False):
    d = np.load(npz_path, allow_pickle=False)
    N_all = len(d["pos0"])
    P = d["pos0"].astype(np.float64)
    center, s, lo_p, hi_p, norm = normalize(
        {"pos0": P}, mode, focus=focus,
        world_center=world_center, world_extent=world_extent)

    # 采样前先剔除两类伪影源：位置离群点、超大尺度 splat。
    if clip_pos:
        keep = (P >= lo_p).all(1) & (P <= hi_p).all(1)
    else:
        keep = np.ones(N_all, bool)
    if max_scale > 0:
        keep &= d["scale"].max(1) < max_scale
    pool = np.flatnonzero(keep)
    idx = (pool[np.linspace(0, len(pool) - 1, n).astype(np.int64)]
           if n and n < len(pool) else pool)
    N = len(idx)

    pos0 = (d["pos0"][idx].astype(np.float64) - center) * s
    motion = d["motion"][idx].astype(np.float64) * s
    # 4DV 的 rocket 资产是「静态场景 + 相机环绕」：绝大多数点 motion≈0（p50=3.8e-3），
    # 但极少数离群点 motion 达 124 世界单位/秒，乘上 dt(≈31s) 会把 splat 甩出 62 个引擎单位
    # → 画面糊成一片（实测缺陷）。静态场景直接清零 motion，时间维只由 sigmaT 门控表达。
    if motion_clip_pct > 0:
        mag = np.linalg.norm(motion, axis=1)
        cap = float(np.percentile(mag, motion_clip_pct))
        if cap > 0:
            scale_m = np.minimum(1.0, cap / np.maximum(mag, 1e-12))
            motion = motion * scale_m[:, None]
    if zero_motion:
        motion = np.zeros_like(motion)
    # native4d：ONNX 退化为「静态基准容器」（pos 恒为 pos0），
    # 真实运动学参数另存 motion.bin，由 GPU compute 求值。
    motion_export = motion.copy()
    if native4d:
        motion = np.zeros_like(motion)
    cov6 = d["cov6"][idx].astype(np.float64) * (s * s)
    # fp16 次正规下限保护：协方差对角线过小的高斯在渲染端会被丢弃。
    # 注意（v0.9.18 诊断）：fp16 最小次正规数是 5.96e-8，旧的固定值 2e-8
    # 比它还小，会被直接 flush 到 0 —— 实测 HQ 资产 1.51% 的点协方差奇异、
    # 12.75% 的点对角线 fp16 相对误差 >10%。这里保留 2e-8 作默认值以兼容
    # 已生成的全部资产，改用 --cov-floor 显式覆盖；推荐 A/B 值 5.96e-8
    # （恰 1 个次正规步长，只触及 3.7% 的点），切勿盲目抬到 6.1e-5
    # （fp16 最小正规数，会把 99.65% 的 splat 撑大、中位放大 9 倍）。
    cov6[:, [0, 3, 5]] = np.maximum(cov6[:, [0, 3, 5]], cov_floor)
    op0 = np.clip(d["opacity"][idx].astype(np.float64) * opacity_gain,
                  0.0, 1.0).reshape(N, 1)
    mut = d["muT"][idx].astype(np.float64)
    sigma_t = np.clip(d["sigmaT"][idx].astype(np.float64), 1e-3, 1e5)
    if const_visible:
        # 静态场景 + 相机轨迹：几何并集后让所有点常显，时间维只由相机运动表达。
        sigma_t = np.full_like(sigma_t, 1.0e4)
    sigma2 = sigma_t * sigma_t                  # 原厂 computeMarginalT: σ² = σT²
    if sigma_clamp > 0:                        # 可选：收窄时间窗让自有渲染器动画更明显
        sigma2 = np.clip(sigma2, sigma_clamp, sigma_clamp * 100.0)
    inv_sigma2 = (1.0 / sigma2).reshape(N, 1)

    color = np.zeros((N, 48), np.float32)
    # 4DV compressed-PLY 路径的 readColor() 直接返回最终 RGB（WGSL @1936454），
    # 不是 SH DC；Visionary 期望 SH DC，故需反算 (rgb-0.5)/SH_C0。
    # 若这里直接填 rgb，画面会被压成 0.64~0.78 的灰白窄区间（实测缺陷）。
    rgb = d["sh0"][idx].astype(np.float32)
    color[:, 0:3] = (rgb - 0.5) / SH_C0

    # 高阶 SH（deg 2）：element sh 24×uchar → coeff = byte*8/255-4（channel-major）。
    # 引擎 color_sh 为「系数交织」布局：c_idx*3+ch，c_idx=1..8 对应 4DV sh0..sh7。
    sh_rest = None
    if "sh_rest" in d:
        sh_rest = d["sh_rest"]
    elif sh_source not in ("", "none"):
        ply = sh_source
        if ply == "auto":
            try:
                ply = json.loads(str(d["meta"].item() if hasattr(d["meta"], "item") else d["meta"]))["source"]
            except Exception:
                ply = ""
        if ply:
            sh_rest = D.read_sh_rest(ply)
    sh_stats = None
    if sh_rest is not None:
        sh_rest = np.asarray(sh_rest, np.float32)
        if len(sh_rest) != N_all:
            raise ValueError(f"sh_rest 长度 {len(sh_rest)} != 点数 {N_all}")
        sr = sh_rest[idx]                                   # [N,3K] ch-major
        K = sr.shape[1] // 3                                # 8(sh2) / 15(sh3)
        color[:, 3:3 + 3 * K] = np.transpose(sr.reshape(N, 3, K), (0, 2, 1)).reshape(N, 3 * K)
        sh_stats = {
            "deg": 2 if K == 8 else 3,
            "coeffs": K,
            "nonzero_pct": round(float((np.abs(sr) > 1e-6).mean() * 100), 3),
            "absmean": round(float(np.abs(sr).mean()), 5),
            "per_coef_absmean": [round(float(np.abs(sr.reshape(N, 3, K)[:, :, k]).mean()), 5)
                                 for k in range(K)],
            "source": "element sh 24×uchar · coeff=byte*8/255-4 · WASM 真值校准 21/24 通道",
        }
    color_amp = np.zeros((N, 48), np.float32)
    color_amp[:, 0:3] = 0.002                          # 极轻脉动，防图优化折叠

    # 紧凑色彩：native4d 的时间是常量，不需要 AMP 防折叠；只导出实际用到的
    # 3+3K 通道并按 f16 存（800k 点从 153MB×2 降到 ~43MB），供分段流式加载。
    K_used = (sh_rest.shape[1] // 3) if sh_rest is not None else 0
    # 注意：引擎 preprocess 的 SH 是固定 24×u32/点（48 个 f16）步长，27 通道会错位；
    # 因此紧凑模式只去掉 AMP 并把 48 通道按 f16 存（800k 点 153MB×2 → 77MB）。
    compact = bool(compact_color and native4d)
    C = 48
    if compact:
        color_init = numpy_helper.from_array(
            np.ascontiguousarray(np.asarray(color, np.float16)), "COLOR")
    else:
        color_init = f32("COLOR", color)

    inits = [
        f32("T_START", [t_start]), f32("T_SPAN", [span]),
        f32("MUT", mut), f32("INV_SIGMA2", inv_sigma2),
        f32("POS0", pos0), f32("MOTION", motion), f32("COV6", cov6),
        f32("OP0", op0), color_init,
        f32("NEG_HALF", [-0.5]), f32("TWO_PI", [2.0 * np.pi]),
        f32("DT_MIN", [-dt_clamp]), f32("DT_MAX", [dt_clamp]),
        numpy_helper.from_array(np.array([N, 1], dtype=np.int64), "SHAPE_N1"),
        numpy_helper.from_array(np.array([N], dtype=np.int32), "NUM"),
        numpy_helper.from_array(np.array([0], dtype=np.int32), "NUM_ZERO"),
    ]
    if not compact:
        inits.append(f32("COLOR_AMP", color_amp))
    # native4d：time 改为常量 initializer，使 ONNX 成为「无输入」的静态模型。
    # 这样引擎的 staticInference 路径（不喂 feeds，只推理一次）才不会报缺少输入。
    if native4d:
        inits.append(f32("time", [0.0]))
    nodes = [
        # t = T_START + time * T_SPAN
        helper.make_node("Mul", ["time", "T_SPAN"], ["t_scaled"]),
        helper.make_node("Add", ["T_START", "t_scaled"], ["t"]),
        # dt = t - muT：位置用钳制后的 dt（复刻原厂「活跃子段」约束），
        # 透明度仍用真实 dt，保证时间轴有渐入渐出。
        helper.make_node("Sub", ["t", "MUT"], ["dt_flat"]),
        helper.make_node("Reshape", ["dt_flat", "SHAPE_N1"], ["dt"]),
        helper.make_node("Clip", ["dt_flat", "DT_MIN", "DT_MAX"], ["dt_clip_flat"]),
        helper.make_node("Reshape", ["dt_clip_flat", "SHAPE_N1"], ["dt_clipped"]),
        # pos(t) = pos0 + motion * clamp(t - muT)
        helper.make_node("Mul", ["MOTION", "dt_clipped"], ["pos_delta"]),
        helper.make_node("Add", ["POS0", "pos_delta"], ["pos"]),
        # w(t) = exp(-0.5 * dt^2 / sigma2)
        helper.make_node("Mul", ["dt", "dt"], ["dt2"]),
        helper.make_node("Mul", ["dt2", "NEG_HALF"], ["z0"]),
        helper.make_node("Mul", ["z0", "INV_SIGMA2"], ["z"]),
        helper.make_node("Exp", ["z"], ["w"]),
        # native4d：opacity 输出 base 值，时间门控 w(t) 由 GPU 乘上（避免重复衰减）
        (helper.make_node("Identity", ["OP0"], ["opacity"]) if native4d
         else helper.make_node("Mul", ["OP0", "w"], ["opacity"])),
        # 打包
        helper.make_node("Concat", ["pos", "opacity", "COV6"], ["gauss_f32"], axis=1),
        helper.make_node("Cast", ["gauss_f32"], ["gaussian_f16"], to=TensorProto.FLOAT16),
        helper.make_node("Add", ["NUM", "NUM_ZERO"], ["num_points"]),
    ]
    # 拓扑序铁律：color_f32 必须先生成再 Cast。旧写法把 Cast(["color_f32"]) 放进主
    # nodes、生成节点放到 nodes += 之后 → onnx.checker 报「not topologically sorted」
    # （compact 路径直接 Cast COLOR 故一直正常，非 compact 路径坏）。按紧凑模式分两支
    # 在同一处构造完整有序序列，两支都过 checker。
    if compact:
        nodes.insert(-1, helper.make_node("Cast", ["COLOR"], ["color_sh"], to=TensorProto.FLOAT16))
    else:
        nodes[-1:-1] = [
            helper.make_node("Mul", ["time", "TWO_PI"], ["ang"]),
            helper.make_node("Sin", ["ang"], ["s"]),
            helper.make_node("Mul", ["COLOR_AMP", "s"], ["color_delta"]),
            helper.make_node("Add", ["COLOR", "color_delta"], ["color_f32"]),
            helper.make_node("Cast", ["color_f32"], ["color_sh"], to=TensorProto.FLOAT16),
        ]
    graph = helper.make_graph(
        nodes, "web4d_real4dgs_from_4dv",
        # native4d 无外部输入（time 已是常量），可直接走引擎的 staticInference
        [] if native4d else [helper.make_tensor_value_info("time", TensorProto.FLOAT, [1])],
        [helper.make_tensor_value_info("gaussian_f16", TensorProto.FLOAT16, [N, 10]),
         helper.make_tensor_value_info("color_sh", TensorProto.FLOAT16, [N, C]),
         helper.make_tensor_value_info("num_points", TensorProto.INT32, [1])],
        initializer=inits,
    )
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 17)])
    model.ir_version = 9
    model.producer_name = "web4D / 4DV real 4DGS transcoder"
    onnx.checker.check_model(model)
    Path(out).parent.mkdir(parents=True, exist_ok=True)
    onnx.save(model, str(out))

    # 资产 sidecar：资产库界面据此展示点数/时长/SH 校验（构建时写入，非实时）
    if True:
        sidecar = Path(out).with_suffix(".meta.json")
        sidecar.write_text(json.dumps({
            "N": N, "duration": span, "source_points": N_all,
            "normalize": {"mode": norm.get("mode"), "center": norm.get("center"),
                          "scale": norm.get("scale"), "extent": norm.get("extent")},
            "file_mb": round(Path(out).stat().st_size / 1048576, 2),
            "sh": sh_stats, "built_at": __import__("datetime").datetime.now().isoformat(timespec="seconds"),
        }, ensure_ascii=False, indent=2), encoding="utf-8")

    # native4d 配套产物：motion.bin（每点 3×u32，GPU 一次上传后永不重传）
    motion_mb = 0.0
    motion_cfg = None
    if motion_out:
        packed = pack_motion_u32(motion_export, mut, sigma_t)
        Path(motion_out).parent.mkdir(parents=True, exist_ok=True)
        Path(motion_out).write_bytes(packed.tobytes())
        motion_mb = round(Path(motion_out).stat().st_size / 1048576, 2)
        motion_cfg = {
            "out": str(motion_out),
            "bytes_per_point": 12,
            "motion_max": float(np.linalg.norm(motion_export, axis=1).max()),
            "motion_p50": float(np.percentile(np.linalg.norm(motion_export, axis=1), 50)),
            "file_mb": motion_mb,
        }

    # 生成时自动暴露 fp16 量化体检，避免「协方差被 flush 成 0」再次悄悄发生
    _diag32 = cov6[:, [0, 3, 5]]
    _diag16 = np.asarray(_diag32, dtype=np.float16).astype(np.float64)
    _rel = np.abs(_diag16 - _diag32) / np.maximum(np.abs(_diag32), 1e-30)

    info = {
        "source_npz": str(npz_path), "out": str(out), "N": N,
        "source_points": N_all, "pool_after_filter": int(len(pool)),
        "max_scale": max_scale, "clip_pos": clip_pos,
        "span": span, "t_start": t_start,
        "normalize": norm,
        "muT_range": [float(mut.min()), float(mut.max())],
        "sigma2_median": float(np.median(sigma2)),
        "sigma_clamp": sigma_clamp, "dt_clamp": dt_clamp,
        "opacity_gain": opacity_gain,
        "opacity_range": [float(op0.min()), float(op0.max())],
        "cov6_diag_median": [float(np.median(cov6[:, 0])),
                             float(np.median(cov6[:, 3])),
                             float(np.median(cov6[:, 5]))],
        "cov_floor": cov_floor,
        "fp16_diag_zero_pct": round(float((_diag16 == 0).any(1).mean() * 100), 4),
        "fp16_diag_subnormal_pct": round(float((np.abs(_diag16) < 6.103515625e-5).mean() * 100), 3),
        "fp16_rel_err_gt10_pct": round(float((_rel.max(1) > 0.10).mean() * 100), 4),
        "pos_bbox": [pos0.min(0).tolist(), pos0.max(0).tolist()],
        "file_mb": round(Path(out).stat().st_size / 1048576, 2),
        "native4d": native4d,
        "motion": motion_cfg,
        "sh": sh_stats,
    }
    return info


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--npz", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--n", type=int, default=40000)
    ap.add_argument("--span", type=float, default=8.0, help="真实时间轴长度（秒）")
    ap.add_argument("--start", type=float, default=0.0)
    ap.add_argument("--mode", choices=["robust", "full"], default="robust")
    ap.add_argument("--sigma-clamp", type=float, default=0.0,
                    help=">0 时把 σ² 下界钳到该值（收窄时间窗，让动画更明显）")
    ap.add_argument("--max-scale", type=float, default=0.05,
                    help="过滤超大尺度 splat（0 = 不过滤）")
    ap.add_argument("--no-clip-pos", action="store_true",
                    help="不按 p1..p99 裁剪位置离群点")
    ap.add_argument("--focus", type=float, default=0.0,
                    help=">0 时以中位数为中心、IQR×focus 为 bbox 聚焦人物主体")
    ap.add_argument("--dt-clamp", type=float, default=0.2,
                    help="位移项使用钳制后的 dt（秒），避免 splat 飞出画面")
    ap.add_argument("--opacity-gain", type=float, default=1.0,
                    help="不透明度增益（补偿降采样造成的画面过淡）")
    ap.add_argument("--norm-center", default="",
                    help="世界坐标取景中心 'x,y,z'（对齐原厂 settings.json 的 camera.target）")
    ap.add_argument("--norm-extent", type=float, default=0.0,
                    help=">0 时用该世界单位宽度做取景范围（对齐原厂 fov×dist 视野高度）")
    ap.add_argument("--zero-motion", action="store_true",
                    help="静态场景：把运动项清零（位置固定在 pos0），时间维仅由 sigmaT 门控表达")
    ap.add_argument("--motion-clip-pct", type=float, default=0.0,
                    help=">0 时把逐点运动速度钳到该分位（剔除 motion 离群点导致的 splat 飞散）")
    ap.add_argument("--native4d", action="store_true",
                    help="原生 4D 模式：ONNX 只作静态基准（pos 恒为 pos0、opacity 为 base 值），"
                         "运动由 GPU compute 求值")
    ap.add_argument("--motion-out", default="",
                    help="导出 motion.bin（每点 3×u32：motion.xy / motion.z+muT / sigmaT），配合 --native4d")
    ap.add_argument("--cov-floor", type=float, default=2e-8,
                    help="协方差对角线 fp16 下限。默认 2e-8 为兼容既有资产（注意它低于 "
                         "fp16 最小次正规 5.96e-8，会 flush 成 0）；A/B 推荐 5.96e-8，"
                         "需桌面 Chrome 真 WebGPU 验证后才可改默认")
    ap.add_argument("--compact-color", action="store_true",
                    help="native4d 专用：只导出实际用到的 3+3K 通道并按 f16 存（800k 点 ~43MB），"
                         "供分段流式加载；不能与动态推理模式混用")
    ap.add_argument("--report", default="")
    ap.add_argument("--const-visible", action="store_true",
                    help="静态场景：σT 置大，所有点在整条时间轴常显（几何并集渲染用）")
    ap.add_argument("--sh-source", default="auto",
                    help="高阶 SH 来源：auto=按 npz meta.source 的 .c.ply 读 element sh；"
                         "none=不写高阶 SH；也可传 .c.ply 路径（rocket 无 sh 段会自动为 none）")
    a = ap.parse_args()
    wc = ([float(v) for v in a.norm_center.split(",")] if a.norm_center else None)
    info = build(a.npz, a.n, a.span, a.start, a.mode, a.out, a.sigma_clamp,
                 a.max_scale, not a.no_clip_pos, a.focus, a.dt_clamp,
                 a.opacity_gain, world_center=wc, world_extent=a.norm_extent,
                 zero_motion=a.zero_motion, motion_clip_pct=a.motion_clip_pct,
                 native4d=a.native4d, motion_out=a.motion_out,
                 cov_floor=a.cov_floor, sh_source=a.sh_source,
                 const_visible=a.const_visible, compact_color=a.compact_color)
    print(json.dumps(info, ensure_ascii=False, indent=2))
    if a.report:
        Path(a.report).write_text(json.dumps(info, ensure_ascii=False, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
