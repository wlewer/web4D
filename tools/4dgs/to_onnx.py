#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""`.4dgs` → Visionary「Gaussian Generator」ONNX（web4D :3001 原生渲染契约）。

为什么需要这条线
----------------
`tools/4dgs/` 已经把各平台产物统一到 `.4dgs`（FreeTimeGS `.ftgs.ply` /
逐帧 3DGS 序列 / 4DV 转码），但 `:3001` 引擎只认 ONNX。此前 `.4dgs → ONNX`
缺一段，训练产物到了容器层就断链；`4dgs_ref.sections_from_pipeline()` 已有
**反方向**（ONNX + motion.bin → .4dgs），正好用来做往返判据。

契约（对齐 vendors/Visionary/src/ONNX/onnx_gpu_io.ts + verify/make_real4dgs_onnx.py）
------------------------------------------------------------------------------------
  输入  time          float32[1]   归一化时间 0..1（native4d 模式：无输入，time 为常量）
  输出  gaussian_f16  float16[N,10] [px,py,pz,opacity, m00,m01,m02,m11,m12,m22]
        color_sh      float16[N,48] SH 系数（degree 3 宽度，低阶补零）
        num_points    int32[1]

`.4dgs` section → 张量
----------------------
  POS0  → pos(t) 的基准位置，按场景 bbox 归一化到引擎相机 [0,1.2,4.2] 的 [-1,1] 量级
  COV6  → 协方差上三角，随位置一起乘 scale²
  OPAC  → 线性不透明度（不是 logit；ftgs_ply.py 已还原）
  SH0C  → SH 系数（**不是 RGB**，不做 (rgb-0.5)/SH_C0 反算），重排到 48 列
  MOTN  → 速度（每秒，乘 scale）；MUT0/SGMT → 时间窗中心/半宽（秒，不缩放）
  SGMT<=0 → 容器语义「恒活跃」：ONNX 路径换成极大 σ 使 w(t)≈1；
            native4d 路径保留 0，由 preprocess.wgsl 的 `sigma_t <= 0 → w=1` 直接处理
  SHAM  → 可选 SH 时间调制振幅；缺省写 0.002 的 DC 微脉动防图优化折叠

两种输出模式
------------
  onnx      （默认）每帧 ORT 推理，时间语义编成 Mul/Add/Exp 计算图，兼容性最好
  native4d  ONNX 退化为静态基准（无输入），运动学另写 motion.bin，
            由 GPU compute 每帧求值（不逐帧推理、显存/带宽更省，8G 共享 GPU 推荐）

纯 CPU：只依赖 numpy / onnx，转换阶段**不需要 GPU**。渲染阶段才需要 WebGPU。

用法
----
    python tools/4dgs/to_onnx.py scene.4dgs --out scene.onnx --report scene.json
    python tools/4dgs/to_onnx.py scene.4dgs --out scene.onnx --mode native4d \
        --motion-out scene.motion.bin
    # :3001 加载（无需改引擎源码，宿主注入模式已支持）
    # http://127.0.0.1:5180/engine/?asset=/models/scene.onnx&duration=<header.duration>
    # 原生 4D 再加 &motion=/models/scene.motion.bin
"""

from __future__ import annotations

import argparse
import importlib
import json
import sys
from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

_HERE = Path(__file__).resolve().parent
if str(_HERE) not in sys.path:
    sys.path.insert(0, str(_HERE))
ref = importlib.import_module("4dgs_ref")

SH_C0 = 0.28209479177387814
TARGET_SH_CHANNELS = 48
ALWAYS_SIGMA_FACTOR = 100.0  # 恒活跃点用 span×100 的 σ，w(t) ≥ 0.99995


def f32(name: str, arr) -> onnx.TensorProto:
    return numpy_helper.from_array(np.asarray(arr, dtype=np.float32), name=name)


def sh0c_to_48(sh: np.ndarray, degree: int, layout: str) -> np.ndarray:
    """把 `.4dgs` SH0C（标准 3DGS PLY：通道块）重排成引擎要的 48 列。

    `.4dgs` / 3DGS PLY 的布局是 channel-major：
        [DC_R,DC_G,DC_B, R_1..R_m, G_1..G_m, B_1..B_m],  m=(deg+1)²-1
    引擎 preprocess.wgsl 默认 `SH_LAYOUT_CHANNEL_MAJOR=false`，即 interleaved：
        [DC_R,DC_G,DC_B, c1_R,c1_G,c1_B, c2_R,c2_G,c2_B, ...]
    两者在 deg>0 时不同，直接零填充会把绿色/蓝色高阶系数读成红色 → 颜色错。
    低阶资产（deg<3）把不存在的系数补 0，GPU 侧 maxShDeg=3 时结果仍正确。
    """
    src = np.asarray(sh, dtype=np.float32)
    n = src.shape[0]
    m = (degree + 1) ** 2 - 1
    need = 3 + 3 * m
    if src.shape[1] != need:
        raise ValueError(f"SH0C 列数 {src.shape[1]} 与 sh_degree={degree} 不符（期望 {need}）")
    out = np.zeros((n, TARGET_SH_CHANNELS), dtype=np.float32)
    out[:, :3] = src[:, :3]
    if layout == "channel-major":
        for c in range(3):
            out[:, 3 + c * 15: 3 + c * 15 + m] = src[:, 3 + c * m: 3 + (c + 1) * m]
    else:  # interleaved（引擎默认）
        for k in range(m):
            out[:, 3 + 3 * k: 3 + 3 * k + 3] = src[:, [3 + k, 3 + m + k, 3 + 2 * m + k]]
    return out


def normalize(pos: np.ndarray, *, mode: str, clip_pct: float, focus: float,
              world_center, world_extent: float) -> tuple[np.ndarray, float, dict]:
    """世界坐标 → 引擎可见量级。与 verify/make_real4dgs_onnx.py 同策略。"""
    p = np.asarray(pos, dtype=np.float64)
    if world_extent > 0:
        center = (np.asarray(world_center, dtype=np.float64)
                  if world_center is not None else (p.min(0) + p.max(0)) / 2.0)
        lo, hi = center - world_extent / 2.0, center + world_extent / 2.0
        tag = "world-camera"
    elif focus > 0:
        q25, q50, q75 = (np.percentile(p, q, axis=0) for q in (25, 50, 75))
        half = (q75 - q25) * focus / 2.0
        lo, hi = q50 - half, q50 + half
        tag = "focus"
    elif mode == "full":
        lo, hi = p.min(0), p.max(0)
        tag = "full"
    else:
        lo = np.percentile(p, clip_pct, axis=0)
        hi = np.percentile(p, 100 - clip_pct, axis=0)
        tag = "robust"
    center = (lo + hi) / 2.0
    extent = float(np.max(hi - lo))
    scale = 2.0 / max(extent, 1e-6)
    return center, scale, {"mode": tag, "center": center.tolist(), "extent": extent,
                          "scale": scale, "clip_pct": clip_pct, "focus": focus,
                          "world_extent": world_extent or None}


def build(src_path: Path, *, out: Path, mode: str, motion_out: str, n: int,
          span: float | None, start: float | None, norm_mode: str, clip_pct: float,
          focus: float, world_center, world_extent: float, dt_clamp: float,
          opacity_gain: float, sh_layout: str, report_path: str) -> dict:
    c = ref.decode(src_path.read_bytes())
    s = c.sections
    header = c.header
    for key in ("POS0", "COV6", "OPAC", "SH0C"):
        if key not in s:
            raise ValueError(f"缺少必需 section：{key}")
    n_all = int(header.num_points)
    dynamic = all(k in s for k in ref.DYNAMIC_FOURCC)

    span = float(header.duration) if span is None else float(span)
    start = float(header.start_time) if start is None else float(start)
    if not (span > 0):
        span = 1.0  # 静态 3DGS 没有时间轴，给个合法分母

    # 采样（默认全量，不做任何画质降级）
    if n and 0 < n < n_all:
        idx = np.linspace(0, n_all - 1, n).astype(np.int64)
    else:
        idx = np.arange(n_all, dtype=np.int64)
    n_out = len(idx)

    pos_raw = np.asarray(s["POS0"], dtype=np.float64)[idx]
    center, scale, norm = normalize(pos_raw, mode=norm_mode, clip_pct=clip_pct,
                                    focus=focus, world_center=world_center,
                                    world_extent=world_extent)
    pos0 = (pos_raw - center) * scale
    cov6 = np.asarray(s["COV6"], dtype=np.float64)[idx] * (scale * scale)
    cov6[:, [0, 3, 5]] = np.maximum(cov6[:, [0, 3, 5]], 2e-8)  # 防 fp16 次正规
    op0 = np.clip(np.asarray(s["OPAC"], dtype=np.float64).reshape(-1)[idx] * opacity_gain,
                  0.0, 1.0).reshape(n_out, 1)

    sh_degree = int(header.sh_degree)
    color = sh0c_to_48(np.asarray(s["SH0C"])[idx], sh_degree, sh_layout)
    if "SHAM" in s:
        color_amp = sh0c_to_48(np.asarray(s["SHAM"])[idx], sh_degree, sh_layout)
    else:
        color_amp = np.zeros((n_out, TARGET_SH_CHANNELS), np.float32)
        color_amp[:, :3] = 0.002  # 防 ORT 把 COLOR 折叠成常量

    if dynamic:
        motion = np.asarray(s["MOTN"], dtype=np.float64).reshape(-1, 3)[idx] * scale
        mu_t = np.asarray(s["MUT0"], dtype=np.float64).reshape(-1)[idx]
        sigma_t = np.asarray(s["SGMT"], dtype=np.float64).reshape(-1)[idx]
    else:
        motion = np.zeros((n_out, 3), np.float64)
        mu_t = np.full(n_out, start, np.float64)
        sigma_t = np.zeros(n_out, np.float64)  # 恒活跃
    always = sigma_t <= 0
    # ONNX 路径没有「恒活跃」分支，用极大 σ 让 w(t)≈1；native4d 的 motion.bin 保留 0。
    sigma_safe = np.where(always, max(span * ALWAYS_SIGMA_FACTOR, 1e3),
                          np.clip(sigma_t, 1e-3, 1e5))
    inv_sigma2 = (1.0 / (sigma_safe * sigma_safe)).reshape(n_out, 1)

    # ---- ONNX 计算图（与 make_real4dgs_onnx.py 同构，保证引擎零改动） ----
    inits = [
        f32("T_START", [start]), f32("T_SPAN", [span]),
        f32("MUT", mu_t), f32("INV_SIGMA2", inv_sigma2),
        f32("POS0", pos0), f32("MOTION", motion), f32("COV6", cov6),
        f32("OP0", op0), f32("COLOR", color), f32("COLOR_AMP", color_amp),
        f32("NEG_HALF", [-0.5]), f32("TWO_PI", [2.0 * np.pi]),
        numpy_helper.from_array(np.array([n_out, 1], dtype=np.int64), "SHAPE_N1"),
        numpy_helper.from_array(np.array([n_out], dtype=np.int32), "NUM"),
        numpy_helper.from_array(np.array([0], dtype=np.int32), "NUM_ZERO"),
    ]
    nodes = [
        helper.make_node("Mul", ["time", "T_SPAN"], ["t_scaled"]),
        helper.make_node("Add", ["T_START", "t_scaled"], ["t"]),
        helper.make_node("Sub", ["t", "MUT"], ["dt_flat"]),
        helper.make_node("Reshape", ["dt_flat", "SHAPE_N1"], ["dt"]),
    ]
    if dt_clamp > 0:
        # 位置用钳制 dt（防离群 motion 把 splat 甩飞），透明度仍用真实 dt
        inits += [f32("DT_MIN", [-dt_clamp]), f32("DT_MAX", [dt_clamp])]
        nodes += [
            helper.make_node("Clip", ["dt_flat", "DT_MIN", "DT_MAX"], ["dt_clip_flat"]),
            helper.make_node("Reshape", ["dt_clip_flat", "SHAPE_N1"], ["dt_clipped"]),
        ]
        pos_dt = "dt_clipped"
    else:
        pos_dt = "dt"
    nodes.append(helper.make_node("Mul", ["MOTION", pos_dt], ["pos_delta"]))
    nodes.append(helper.make_node("Add", ["POS0", "pos_delta"], ["pos"]))

    if mode == "native4d":
        # 静态基准：位置/透明度/颜色都取常量；时间由 GPU compute + motion.bin 求值
        inits.append(f32("time", [0.0]))
        nodes = [helper.make_node("Identity", ["POS0"], ["pos"]),
                 helper.make_node("Identity", ["OP0"], ["opacity"]),
                 helper.make_node("Identity", ["COLOR"], ["color_f32"])]
    else:
        nodes += [
            helper.make_node("Mul", ["dt", "dt"], ["dt2"]),
            helper.make_node("Mul", ["dt2", "NEG_HALF"], ["z0"]),
            helper.make_node("Mul", ["z0", "INV_SIGMA2"], ["z"]),
            helper.make_node("Exp", ["z"], ["w"]),
            helper.make_node("Mul", ["OP0", "w"], ["opacity"]),
            helper.make_node("Mul", ["time", "TWO_PI"], ["ang"]),
            helper.make_node("Sin", ["ang"], ["s"]),
            helper.make_node("Mul", ["COLOR_AMP", "s"], ["color_delta"]),
            helper.make_node("Add", ["COLOR", "color_delta"], ["color_f32"]),
        ]
    nodes += [
        helper.make_node("Concat", ["pos", "opacity", "COV6"], ["gauss_f32"], axis=1),
        helper.make_node("Cast", ["gauss_f32"], ["gaussian_f16"], to=TensorProto.FLOAT16),
        helper.make_node("Cast", ["color_f32"], ["color_sh"], to=TensorProto.FLOAT16),
        helper.make_node("Add", ["NUM", "NUM_ZERO"], ["num_points"]),
    ]
    graph = helper.make_graph(
        nodes, "web4d_4dgs_from_container",
        [] if mode == "native4d" else [helper.make_tensor_value_info("time", TensorProto.FLOAT, [1])],
        [helper.make_tensor_value_info("gaussian_f16", TensorProto.FLOAT16, [n_out, 10]),
         helper.make_tensor_value_info("color_sh", TensorProto.FLOAT16, [n_out, 48]),
         helper.make_tensor_value_info("num_points", TensorProto.INT32, [1])],
        initializer=inits,
    )
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 17)])
    model.ir_version = 9
    model.producer_name = "web4D / .4dgs -> ONNX transcoder"
    onnx.checker.check_model(model)
    out.parent.mkdir(parents=True, exist_ok=True)
    onnx.save(model, str(out))

    motion_info = None
    if motion_out:
        # 归一化只影响 motion（位移/秒），MUT0/SGMT 保持秒语义；SGMT<=0 原样保留，
        # preprocess.wgsl 会把它判为恒活跃。
        scaled = {
            "MOTN": motion.astype(np.float16),
            "MUT0": mu_t.astype(np.float16).reshape(-1),
            "SGMT": sigma_t.astype(np.float16).reshape(-1),
        }
        blob = ref.to_motion_bin(scaled)
        p = Path(motion_out)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(blob)
        motion_info = {"path": str(p), "bytes": len(blob),
                       "bytes_per_point": 12, "always_on_points": int(always.sum())}

    warnings = []
    if not dynamic:
        warnings.append("容器无时间通道（静态 3DGS）：时间维退化为恒活跃，仍可在 :3001 渲染")
    if int(always.sum()):
        warnings.append(f"{int(always.sum())} 点恒活跃（SGMT<=0）：ONNX 用 σ=span×100 表达，"
                        "native4d 由 GPU 直接判 w=1")
    if sh_degree > 0:
        warnings.append(f"sh_degree={sh_degree}>0：已按 {sh_layout} 重排到 48 列；"
                        "若引擎启用 SH_LAYOUT_CHANNEL_MAJOR，请用 --sh-layout channel-major")
    if n_out > 300000:
        warnings.append(f"{n_out} 点 → ONNX 约 {out.stat().st_size / 1e6:.0f} MB；"
                        "8G 共享 GPU 建议 --n 降采样或 --mode native4d")

    info = {
        "source": str(src_path), "out": str(out),
        "mode": mode, "motion": motion_info,
        "num_points": n_out, "source_points": n_all,
        "sampled": n_out != n_all,
        "sh_degree": sh_degree, "sh_layout": sh_layout,
        "dynamic": dynamic,
        "span_seconds": span, "start_seconds": start,
        "dt_clamp": dt_clamp, "opacity_gain": opacity_gain,
        "normalize": norm,
        "always_on_points": int(always.sum()),
        "sigma_t_median": float(np.median(sigma_t[~always])) if (~always).any() else None,
        "mu_t_range": [float(mu_t.min()), float(mu_t.max())],
        "motion_max": float(np.linalg.norm(motion, axis=1).max()),
        "opacity_range": [float(op0.min()), float(op0.max())],
        "pos_bbox": [pos0.min(0).tolist(), pos0.max(0).tolist()],
        "file_mb": round(out.stat().st_size / 1e6, 2),
        "warnings": warnings,
        "viewer_url": (f"?asset={out.name}&duration={span:g}" +
                       ("&motion=" + Path(motion_out).name if motion_out else "")),
    }
    if report_path:
        Path(report_path).parent.mkdir(parents=True, exist_ok=True)
        Path(report_path).write_text(json.dumps(info, ensure_ascii=False, indent=2), encoding="utf-8")
    return info


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description=".4dgs → :3001 Gaussian Generator ONNX（纯 CPU）")
    ap.add_argument("src", help="输入 .4dgs")
    ap.add_argument("--out", required=True, help="输出 .onnx")
    ap.add_argument("--mode", choices=["onnx", "native4d"], default="onnx",
                    help="onnx=每帧 ORT 推理；native4d=静态基准 + motion.bin(GPU compute)")
    ap.add_argument("--motion-out", default="", help="native4d 配套 motion.bin 路径")
    ap.add_argument("--n", type=int, default=0, help="采样点数（0=全量，默认不降质）")
    ap.add_argument("--span", type=float, default=None, help="覆盖时间轴秒长（默认取 header.duration）")
    ap.add_argument("--start", type=float, default=None, help="覆盖起始秒（默认取 header.start_time）")
    ap.add_argument("--norm-mode", choices=["robust", "full"], default="robust")
    ap.add_argument("--clip-pct", type=float, default=1.0, help="robust 归一化的分位裁剪")
    ap.add_argument("--focus", type=float, default=0.0, help=">0 时 IQR×focus 聚焦主体")
    ap.add_argument("--norm-center", default="", help="世界取景中心 'x,y,z'")
    ap.add_argument("--norm-extent", type=float, default=0.0, help=">0 时用该世界宽度取景")
    ap.add_argument("--dt-clamp", type=float, default=0.0, help=">0 时钳制位置项 dt（默认不钳位）")
    ap.add_argument("--opacity-gain", type=float, default=1.0)
    ap.add_argument("--sh-layout", choices=["interleaved", "channel-major"], default="interleaved",
                    help="引擎 preprocess.wgsl 默认 interleaved；启用 CHANNEL_MAJOR 时用后者")
    ap.add_argument("--report", default="")
    a = ap.parse_args(argv)

    if a.mode == "native4d" and not a.motion_out:
        ap.error("--mode native4d 必须同时给 --motion-out（否则 GPU 没有运动学数据）")
    wc = [float(v) for v in a.norm_center.split(",")] if a.norm_center else None
    info = build(Path(a.src), out=Path(a.out), mode=a.mode, motion_out=a.motion_out,
                 n=a.n, span=a.span, start=a.start, norm_mode=a.norm_mode,
                 clip_pct=a.clip_pct, focus=a.focus, world_center=wc,
                 world_extent=a.norm_extent, dt_clamp=a.dt_clamp,
                 opacity_gain=a.opacity_gain, sh_layout=a.sh_layout,
                 report_path=a.report)
    print(json.dumps(info, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
