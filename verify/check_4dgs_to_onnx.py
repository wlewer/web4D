#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""`.4dgs → ONNX` 转接线判据（含阴性对照）。

覆盖
----
A 契约       输出张量名/shape/dtype、num_points、无 NaN
B 时间语义   pos(t) 漂移、时间门控 w(t) 随 t 变化、恒活跃哨兵
C 原生 4D    native4d 静态基准 + motion.bin 往返 .4dgs（唯一真源对照）
D SH 布局    degree>0 的通道块 → 48 列重排可无损逆变换
E 静态 3DGS  无时间通道的容器也能转（时间维退化为恒活跃）
F 采样        --n 后 num_points 与资产一致
G 阴性对照    去掉恒活跃特判 / 去掉 SH 重排 / 打乱 T_SPAN，必须变红

运行：.venv/Scripts/python.exe verify/check_4dgs_to_onnx.py
"""

from __future__ import annotations

import importlib
import json
import sys
from pathlib import Path

import numpy as np
import onnx
import onnxruntime as ort
from onnx import numpy_helper

# native4d 的 T_START/T_SPAN/MUT 等 initializer 是给 sections_from_pipeline 往返用的
# 元数据载体，ORT 会提示「未被任何 node 使用」并清理 session 内副本（不影响文件与输出）。
ort.set_default_logger_severity(3)

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools" / "4dgs"))
ref = importlib.import_module("4dgs_ref")
to_onnx = importlib.import_module("to_onnx")

WORK = ROOT / "verify" / "out" / "to_onnx_check"
WORK.mkdir(parents=True, exist_ok=True)
SRC = ROOT / "verify" / "out" / "platform" / "sigma-edge.4dgs"  # 1200 点，含 100 个恒活跃点

PASS = 0
FAIL = 0


def check(name: str, ok: bool, detail: str = "") -> bool:
    global PASS, FAIL
    if ok:
        PASS += 1
        print(f"  [PASS] {name}" + (f" · {detail}" if detail else ""))
    else:
        FAIL += 1
        print(f"  [FAIL] {name}" + (f" · {detail}" if detail else ""))
    return ok


def expect_red(name: str, wrong_ok: bool, detail: str = "") -> None:
    """阴性对照：错误写法必须「不合格」。"""
    check(name + "（阴性对照必须变红）", not wrong_ok, detail)


def run_session(path: Path, t: float | None = None):
    sess = ort.InferenceSession(str(path), providers=["CPUExecutionProvider"])
    feeds = {} if t is None else {"time": np.array([t], dtype=np.float32)}
    out = sess.run(None, feeds)
    return sess, dict(zip([o.name for o in sess.get_outputs()], out))


def init_map(path: Path) -> dict:
    return {i.name: numpy_helper.to_array(i) for i in onnx.load(str(path)).graph.initializer}


def rel_err(a, b) -> float:
    a, b = np.asarray(a, np.float64), np.asarray(b, np.float64)
    return float(np.median(np.abs(a - b) / np.maximum(np.abs(b), 1e-8)))


def make_container(path: Path, sections: dict, *, sh_degree: int, duration: float,
                   start_time: float = 0.0) -> None:
    n = np.asarray(sections["POS0"]).shape[0]
    blob = ref.encode(sections, num_points=n, sh_degree=sh_degree,
                      start_time=start_time, duration=duration)
    path.write_bytes(blob)


def invert_sh48(color48: np.ndarray, degree: int, layout: str) -> np.ndarray:
    """sh0c_to_48 的逆：从 48 列取回源 SH0C 的紧凑通道块布局。"""
    m = (degree + 1) ** 2 - 1
    out = np.zeros((color48.shape[0], 3 + 3 * m), np.float32)
    out[:, :3] = color48[:, :3]
    if layout == "channel-major":
        for c in range(3):
            out[:, 3 + c * m: 3 + (c + 1) * m] = color48[:, 3 + c * 15: 3 + c * 15 + m]
    else:
        for k in range(m):
            out[:, 3 + k] = color48[:, 3 + 3 * k]
            out[:, 3 + m + k] = color48[:, 3 + 3 * k + 1]
            out[:, 3 + 2 * m + k] = color48[:, 3 + 3 * k + 2]
    return out


def main() -> int:
    if not SRC.exists():
        print(f"缺少基准资产 {SRC}；先跑 verify/check_platform_import.py")
        return 2

    # ---------------------------------------------------------------- A/B
    print("\n[A/B] ONNX 契约与时间语义（sigma-edge.4dgs）")
    onnx_path = WORK / "sigma-edge.onnx"
    report = to_onnx.build(SRC, out=onnx_path, mode="onnx", motion_out="", n=0,
                           span=None, start=None, norm_mode="robust", clip_pct=1.0,
                           focus=0.0, world_center=None, world_extent=0.0,
                           dt_clamp=0.0, opacity_gain=1.0, sh_layout="interleaved",
                           report_path="")
    sess, o0 = run_session(onnx_path, 0.0)
    _, o5 = run_session(onnx_path, 0.5)
    _, o10 = run_session(onnx_path, 1.0)
    g, sh, num = o0["gaussian_f16"], o0["color_sh"], o0["num_points"]

    check("输出名齐全", set(o0) == {"gaussian_f16", "color_sh", "num_points"}, str(sorted(o0)))
    check("gaussian_f16 shape/dtype", g.shape == (1200, 10) and g.dtype == np.float16, str(g.shape))
    check("color_sh shape/dtype", sh.shape == (1200, 48) and sh.dtype == np.float16, str(sh.shape))
    check("num_points", int(num[0]) == 1200 and num.dtype == np.int32, str(num))
    check("全时点无 NaN/Inf", all(np.isfinite(x.astype(np.float32)).all() for x in list(o0.values()) + list(o5.values()) + list(o10.values())))

    pos_drift = float(np.median(np.linalg.norm(
        o5["gaussian_f16"][:, :3].astype(np.float32) - g[:, :3].astype(np.float32), axis=1)))
    check("pos(t) 随时间漂移（运动项生效）", pos_drift > 1e-3, f"中位漂移={pos_drift:.5f}")
    vis = [float((x["gaussian_f16"][:, 3].astype(np.float32) > 0.01).mean())
           for x in (o0, o5, o10)]
    check("时间门控使可见点比例变化", max(vis) - min(vis) > 0.01,
          f"t=0/0.5/1 可见比例={[round(v, 3) for v in vis]}")

    # 恒活跃哨兵：SGMT<=0 的点在 ONNX 里被换成 σ=span×100，w(t)≈1
    src = ref.decode(SRC.read_bytes())
    always_mask = np.asarray(src.sections["SGMT"], np.float64).reshape(-1) <= 0
    init = init_map(onnx_path)
    base = np.asarray(init["OP0"], np.float32).reshape(-1)
    ratios = [float(np.min(o["gaussian_f16"][always_mask, 3].astype(np.float32) /
                           np.maximum(base[always_mask], 1e-9)))
              for o in (o0, o5, o10)]
    check("恒活跃点全时段 w≈1", min(ratios) > 0.999, f"最小比值={min(ratios):.6f}")
    # 阴性对照：若照搬旧写法 clip(σ,1e-3,..)，这些点会在 t=0.5 几乎全灭
    wrong_w = float(np.exp(-0.5 * ((report["span_seconds"] * 0.5) / 1e-3) ** 2))
    expect_red("恒活跃点若用 clip(σ,1e-3) 会全灭", wrong_w > 1e-6,
               f"错误写法 w={wrong_w:.3g}（正确写法 min={min(ratios):.6f}）")

    # 时间轴：T_SPAN 必须等于容器 duration（写死 4s 会 8.5 倍速，v0.8.4 的旧坑）
    check("T_SPAN 取容器 duration 而非硬编码", abs(float(init["T_SPAN"][0]) - float(src.header.duration)) < 1e-6,
          f"T_SPAN={float(init['T_SPAN'][0]):g} vs header={src.header.duration:g}")
    bad_consistent = abs(4.0 - float(src.header.duration)) < 1e-6
    expect_red("T_SPAN 若写死 4s 不能通过容器一致性校验", bad_consistent,
               f"写死 4s vs header {src.header.duration:g}s")

    # ---------------------------------------------------------------- C
    print("\n[C] native4d：静态基准 + motion.bin 往返 .4dgs")
    n_onnx = WORK / "sigma-edge-native.onnx"
    motion = WORK / "sigma-edge.motion.bin"
    to_onnx.build(SRC, out=n_onnx, mode="native4d", motion_out=str(motion), n=0,
                  span=None, start=None, norm_mode="robust", clip_pct=1.0,
                  focus=0.0, world_center=None, world_extent=0.0,
                  dt_clamp=0.0, opacity_gain=1.0, sh_layout="interleaved",
                  report_path="")
    nsess, nout = run_session(n_onnx, None)
    check("native4d 无外部输入（staticInference 可跑）", len(nsess.get_inputs()) == 0)
    check("native4d 输出仍为三件套", set(nout) == {"gaussian_f16", "color_sh", "num_points"})
    rt, ctx = ref.sections_from_pipeline(str(n_onnx), str(motion))

    center = np.asarray(report["normalize"]["center"], np.float64)
    scale = float(report["normalize"]["scale"])
    want = {
        "POS0": (np.asarray(src.sections["POS0"], np.float64) - center) * scale,
        "COV6": np.asarray(src.sections["COV6"], np.float64) * scale * scale,
        "OPAC": np.asarray(src.sections["OPAC"], np.float64).reshape(-1),
        "SH0C": np.asarray(src.sections["SH0C"], np.float32),
        "MOTN": np.asarray(src.sections["MOTN"], np.float64).reshape(-1, 3) * scale,
        "MUT0": np.asarray(src.sections["MUT0"], np.float64).reshape(-1),
        "SGMT": np.asarray(src.sections["SGMT"], np.float64).reshape(-1),
    }
    for key, w in want.items():
        got = np.asarray(rt[key], np.float64).reshape(w.shape)
        e = rel_err(got, w)
        check(f"往返 {key} 相对误差 < 2e-3", e < 2e-3, f"{e:.3e}")
    check("往返 sh_degree 与源一致", ctx["sh_degree"] == src.header.sh_degree,
          f"{ctx['sh_degree']} vs {src.header.sh_degree}")
    check("往返 duration/start_time 与源一致",
          abs(ctx["duration"] - src.header.duration) < 1e-5
          and abs(ctx["start_time"] - src.header.start_time) < 1e-5,
          f"{ctx['duration']:g}/{ctx['start_time']:g}")
    check("motion.bin 逐字节与容器时间通道一致",
          motion.read_bytes() == ref.to_motion_bin({
              "MOTN": want["MOTN"].astype(np.float16),
              "MUT0": want["MUT0"].astype(np.float16),
              "SGMT": want["SGMT"].astype(np.float16)}),
          f"{motion.stat().st_size} B = 1200×12")

    # ---------------------------------------------------------------- D
    print("\n[D] degree>0 的 SH 重排（通道块 → 引擎 48 列）")
    rng = np.random.default_rng(11)
    for degree in (1, 3):
        m = (degree + 1) ** 2 - 1
        sh_src = rng.normal(0, 0.1, (7, 3 + 3 * m)).astype(np.float32)
        for layout in ("interleaved", "channel-major"):
            padded = to_onnx.sh0c_to_48(sh_src, degree, layout)
            back = invert_sh48(padded, degree, layout)
            check(f"deg={degree} {layout} 逆变换无损",
                  np.allclose(back, sh_src, atol=1e-6), f"maxΔ={np.abs(back - sh_src).max():.2e}")
            if degree == 1 and layout == "interleaved":
                naive = np.zeros((7, 48), np.float32)
                naive[:, :sh_src.shape[1]] = sh_src
                expect_red("SH 直接零填充（不重排）会读错绿色通道",
                           np.allclose(invert_sh48(naive, degree, layout), sh_src, atol=1e-6),
                           f"G 块 maxΔ={np.abs(invert_sh48(naive, degree, layout)[:, 3 + m:3 + 2 * m] - sh_src[:, 3 + m:3 + 2 * m]).max():.3g}")

    # 造一个真实 deg=1 容器走完整转换链
    deg1 = WORK / "deg1.4dgs"
    n = 9
    sections = {
        "POS0": rng.normal(0, 1, (n, 3)).astype(np.float32),
        "COV6": np.tile(np.array([0.01, 0, 0, 0.01, 0, 0.01], np.float32), (n, 1)),
        "OPAC": np.full(n, 0.8, np.float32),
        "SH0C": rng.normal(0, 0.1, (n, 12)).astype(np.float16),
        "MOTN": rng.normal(0, 0.02, (n, 3)).astype(np.float16),
        "MUT0": rng.uniform(0, 2, n).astype(np.float16),
        "SGMT": np.full(n, 0.5, np.float16),
    }
    make_container(deg1, sections, sh_degree=1, duration=2.0)
    deg1_onnx = WORK / "deg1.onnx"
    to_onnx.build(deg1, out=deg1_onnx, mode="onnx", motion_out="", n=0,
                  span=None, start=None, norm_mode="robust", clip_pct=1.0,
                  focus=0.0, world_center=None, world_extent=0.0,
                  dt_clamp=0.0, opacity_gain=1.0, sh_layout="interleaved",
                  report_path="")
    _, d1 = run_session(deg1_onnx, 0.3)
    check("deg=1 容器转换后 color_sh 仍 48 列且无 NaN",
          d1["color_sh"].shape == (n, 48) and np.isfinite(d1["color_sh"].astype(np.float32)).all())
    c48 = np.asarray(init_map(deg1_onnx)["COLOR"], np.float32)
    check("deg=1 真实链路的 COLOR 可逆变回 SH0C",
          np.allclose(invert_sh48(c48, 1, "interleaved"), sections["SH0C"].astype(np.float32), atol=1e-6))

    # ---------------------------------------------------------------- E/F
    print("\n[E/F] 静态 3DGS 与采样")
    static = WORK / "static.4dgs"
    make_container(static, {k: sections[k] for k in ("POS0", "COV6", "OPAC", "SH0C")},
                   sh_degree=1, duration=0.0)
    static_onnx = WORK / "static.onnx"
    info = to_onnx.build(static, out=static_onnx, mode="onnx", motion_out="", n=0,
                         span=None, start=None, norm_mode="robust", clip_pct=1.0,
                         focus=0.0, world_center=None, world_extent=0.0,
                         dt_clamp=0.0, opacity_gain=1.0, sh_layout="interleaved",
                         report_path="")
    _, st0 = run_session(static_onnx, 0.0)
    _, st1 = run_session(static_onnx, 1.0)
    check("无时间通道容器也能转（静态 3DGS）", not info["dynamic"])
    check("静态资产全时段画面不变（恒活跃）",
          np.allclose(st0["gaussian_f16"].astype(np.float32), st1["gaussian_f16"].astype(np.float32), atol=1e-5),
          f"maxΔ={np.abs(st0['gaussian_f16'].astype(np.float32) - st1['gaussian_f16'].astype(np.float32)).max():.2e}")

    sampled = WORK / "sampled.onnx"
    to_onnx.build(SRC, out=sampled, mode="onnx", motion_out="", n=300,
                  span=None, start=None, norm_mode="robust", clip_pct=1.0,
                  focus=0.0, world_center=None, world_extent=0.0,
                  dt_clamp=0.0, opacity_gain=1.0, sh_layout="interleaved",
                  report_path="")
    _, so = run_session(sampled, 0.2)
    check("--n 300 后 num_points=300 且张量维度一致",
          int(so["num_points"][0]) == 300 and so["gaussian_f16"].shape == (300, 10))

    # ---------------------------------------------------------------- G
    print("\n[G] 阴性对照汇总")
    bad = WORK / "bad-dt-clamp.onnx"
    to_onnx.build(SRC, out=bad, mode="onnx", motion_out="", n=0,
                  span=None, start=None, norm_mode="robust", clip_pct=1.0,
                  focus=0.0, world_center=None, world_extent=0.0,
                  dt_clamp=0.2, opacity_gain=1.0, sh_layout="interleaved",
                  report_path="")
    _, b0 = run_session(bad, 0.0)
    _, b1 = run_session(bad, 0.5)
    drift_bad = float(np.median(np.linalg.norm(
        b1["gaussian_f16"][:, :3].astype(np.float32) - b0["gaussian_f16"][:, :3].astype(np.float32), axis=1)))
    expect_red("恢复旧写法 dt_clamp=0.2 运动必须受损", drift_bad >= pos_drift,
               f"钳制后漂移={drift_bad:.5f} vs 不钳制={pos_drift:.5f}")

    summary = {"pass": PASS, "fail": FAIL, "workdir": str(WORK),
               "pos_drift": pos_drift, "always_min_ratio": min(ratios),
               "visible_ratio": vis}
    (WORK / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\n合计 {PASS} PASS / {FAIL} FAIL · 产物 {WORK}")
    return 0 if FAIL == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
