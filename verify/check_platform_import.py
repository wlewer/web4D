#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
平台导入验收：`.ftgs.ply` 直映 + 逐帧序列拟合
=============================================

判据分四层：

  A. **零损失直映**：合成真值 → 写 `.ftgs.ply` v1 → 导入 `.4dgs` → 参数恢复。
     同时验证「容器求值公式」与「FreeTimeGS 文档公式」逐点一致——
     这是比字段比对更强的判据：字段对了但公式错了，画面照样不对。
  B. **可逆导出**：`.4dgs` → `.ftgs.ply`（特征分解反解 Σ）→ 再导入，Σ 与位姿等价。
  C. **序列拟合**：合成真值运动学 → 逐帧采样写标准 3DGS PLY → 拟合 → 真值比对；
     并做 **K=2..20 帧数扫描**，用实测误差确定 `MIN_FRAMES_FOR_SIGMA`。
  D. **阴性对照**（每条都必须变红）：
     E1 帧序打乱 · E2 时间单位误用 · E3 `time_units` 非法 · E4 opacity 二次 sigmoid

用法：
    python verify/check_platform_import.py [--workdir verify/out/platform]
"""

from __future__ import annotations

import argparse
import importlib
import os
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "tools", "4dgs"))

ref = importlib.import_module("4dgs_ref")
ftgs = importlib.import_module("ftgs_ply")
seq = importlib.import_module("sequence_fit")

PASS, FAIL = "✓", "✗"
_failures: list[str] = []


def check(name: str, ok: bool, detail: str = "") -> bool:
    print(f"  [{PASS if ok else FAIL}] {name}{('  ' + detail) if detail else ''}")
    if not ok:
        _failures.append(name)
    return ok


def expect_error(name: str, fn) -> bool:
    try:
        fn()
    except Exception as exc:  # noqa: BLE001
        print(f"  [{PASS}] {name}  →  已拒绝：{type(exc).__name__}: {str(exc)[:90]}")
        return True
    print(f"  [{FAIL}] {name}  →  居然通过了（判据失效）")
    _failures.append(name)
    return False


# ---------------------------------------------------------------------------
# 合成真值
# ---------------------------------------------------------------------------

def make_truth(n: int, duration: float, seed: int = 7, sh_degree: int = 1) -> dict:
    rng = np.random.default_rng(seed)
    n_sh = 3 * (sh_degree + 1) ** 2
    return {
        "pos0": rng.normal(0, 1.0, (n, 3)).astype(np.float32),
        "motion": (rng.normal(0, 0.25, (n, 3))).astype(np.float32),
        "mu_t": rng.uniform(0.2 * duration, 0.8 * duration, n).astype(np.float32),
        "sigma_t": rng.uniform(0.10, 0.35, n).astype(np.float32),
        "opacity": rng.uniform(0.35, 0.95, n).astype(np.float32),
        "scale": np.exp(rng.normal(-3.0, 0.3, (n, 3))).astype(np.float32),
        "quat": (lambda q: q / np.linalg.norm(q, axis=1, keepdims=True))(
            rng.normal(0, 1, (n, 4)).astype(np.float32)),
        "sh": (rng.normal(0, 0.4, (n, n_sh))).astype(np.float32),
        "sh_degree": sh_degree,
        "duration": duration,
    }


def truth_to_ftgs_ply(path: str, truth: dict) -> None:
    """按 FreeTimeGS README 的字段语义写 `.ftgs.ply` v1。"""
    D = truth["duration"]
    n = truth["pos0"].shape[0]
    sh = truth["sh"]
    rot = ftgs._xyzw_to_wxyz(truth["quat"].astype(np.float64))
    cols = {
        "x": truth["pos0"][:, 0], "y": truth["pos0"][:, 1], "z": truth["pos0"][:, 2],
        "nx": np.zeros(n), "ny": np.zeros(n), "nz": np.zeros(n),
        "f_dc_0": sh[:, 0], "f_dc_1": sh[:, 1], "f_dc_2": sh[:, 2],
    }
    for i in range(3, sh.shape[1]):
        cols[f"f_rest_{i - 3}"] = sh[:, i]
    cols.update({
        "opacity": ftgs._logit(truth["opacity"]),
        "scale_0": np.log(truth["scale"][:, 0]),
        "scale_1": np.log(truth["scale"][:, 1]),
        "scale_2": np.log(truth["scale"][:, 2]),
        "rot_0": rot[:, 0], "rot_1": rot[:, 1], "rot_2": rot[:, 2], "rot_3": rot[:, 3],
        "time": truth["mu_t"] / D,
        "log_duration": np.log(np.maximum(truth["sigma_t"], 1e-6) / D),
        "velocity_0": truth["motion"][:, 0] * D,
        "velocity_1": truth["motion"][:, 1] * D,
        "velocity_2": truth["motion"][:, 2] * D,
    })
    order = ftgs.FTGS_FIELDS_BASE[:9] + [f"f_rest_{i}" for i in range(sh.shape[1] - 3)] \
        + ftgs.FTGS_FIELDS_BASE[10:]
    ftgs.write_ply(path, cols, comments=[
        "ftgs_version 1", "time_units normalized",
        f"sh_degree {truth['sh_degree']}", "use_velocity 1",
        "min_duration 0.02", "opacity_floor 0.0001",
    ], order=order)


def write_3dgs_frame(path: str, pos: np.ndarray, opacity: np.ndarray, truth: dict) -> None:
    """写一帧标准 3DGS PLY（4DGaussians `time_XXXXX.ply` 布局）。"""
    n = pos.shape[0]
    sh = truth["sh"]
    rot = ftgs._xyzw_to_wxyz(truth["quat"].astype(np.float64))
    cols = {
        "x": pos[:, 0], "y": pos[:, 1], "z": pos[:, 2],
        "nx": np.zeros(n), "ny": np.zeros(n), "nz": np.zeros(n),
        "f_dc_0": sh[:, 0], "f_dc_1": sh[:, 1], "f_dc_2": sh[:, 2],
    }
    for i in range(3, sh.shape[1]):
        cols[f"f_rest_{i - 3}"] = sh[:, i]
    cols.update({
        "opacity": ftgs._logit(opacity),
        "scale_0": np.log(truth["scale"][:, 0]),
        "scale_1": np.log(truth["scale"][:, 1]),
        "scale_2": np.log(truth["scale"][:, 2]),
        "rot_0": rot[:, 0], "rot_1": rot[:, 1], "rot_2": rot[:, 2], "rot_3": rot[:, 3],
    })
    order = ftgs.FTGS_FIELDS_BASE[:9] + [f"f_rest_{i}" for i in range(sh.shape[1] - 3)] \
        + ftgs.FTGS_FIELDS_BASE[10:18]
    ftgs.write_ply(path, cols, comments=[f"sh_degree {truth['sh_degree']}"], order=order)


def sample_sequence(truth: dict, t: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """按容器/FreeTimeGS 同一套公式采样：pos(t)、alpha(t)。"""
    dt = t[None, :] - truth["mu_t"][:, None]
    pos = truth["pos0"][:, None, :] + truth["motion"][:, None, :] * dt[:, :, None]
    alpha = truth["opacity"][:, None] * np.exp(
        -0.5 * (dt / np.maximum(truth["sigma_t"][:, None], 1e-9)) ** 2)
    return pos, alpha


def rel_err(got: np.ndarray, want: np.ndarray) -> float:
    got = np.asarray(got, dtype=np.float64).reshape(-1)
    want = np.asarray(want, dtype=np.float64).reshape(-1)
    denom = np.maximum(np.abs(want), 1e-6)
    return float(np.median(np.abs(got - want) / denom))


# ---------------------------------------------------------------------------

def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--workdir", default="verify/out/platform")
    ap.add_argument("--frames", type=int, default=16)
    args = ap.parse_args()
    os.makedirs(args.workdir, exist_ok=True)

    print("=" * 78)
    print("平台导入验收：.ftgs.ply 零损失直映 + 逐帧序列拟合")
    print("=" * 78)

    D = 4.0
    truth = make_truth(20000, D, sh_degree=1)
    ftgs_path = os.path.join(args.workdir, "truth.ftgs.ply")
    truth_to_ftgs_ply(ftgs_path, truth)
    print(f"\n[0] 合成真值 {truth['pos0'].shape[0]} 点 · sh_degree={truth['sh_degree']}"
          f" · duration={D}s → {ftgs_path}")

    # ---------------------------------------------------------------- A
    print("\n[A] .ftgs.ply → .4dgs 零损失直映")
    sections, meta = ftgs.ftgs_to_sections(ftgs_path, duration=D)
    blob = ref.encode(sections, num_points=meta["num_points"], sh_degree=meta["sh_degree"],
                      duration=D)
    c = ref.decode(blob)
    print(f"  容器 {len(blob)/1e6:.2f} MB · {c.header.num_points} 点 · "
          f"{len(c.toc)} sections · sh_degree={c.header.sh_degree}")

    for name, want, tol in (
        ("POS0", truth["pos0"], 1e-6),
        ("OPAC", truth["opacity"], 2e-5),
        ("MOTN", truth["motion"], 2e-3),
        ("MUT0", truth["mu_t"], 2e-3),
        ("SGMT", truth["sigma_t"], 2e-3),
        ("SH0C", truth["sh"], 2e-2),
    ):
        got = np.asarray(c.sections[name], dtype=np.float64)
        e = rel_err(got, want)
        check(f"{name} 相对误差中位 < {tol:g}", e < tol, f"{e:.3e}")

    # 比字段更强的判据：两份实现的求值公式逐点一致
    t_probe = np.linspace(0.0, D, 9)
    dt = t_probe[None, :] - truth["mu_t"][:, None]
    pos_ref = truth["pos0"][:, None, :] + truth["motion"][:, None, :] * dt[:, :, None]
    alpha_ref = truth["opacity"][:, None] * np.exp(
        -0.5 * (dt / truth["sigma_t"][:, None]) ** 2)

    pos0_c = np.asarray(c.sections["POS0"], dtype=np.float64)
    mot_c = np.asarray(c.sections["MOTN"], dtype=np.float64)
    mut_c = np.asarray(c.sections["MUT0"], dtype=np.float64).reshape(-1)
    sgt_c = np.asarray(c.sections["SGMT"], dtype=np.float64).reshape(-1)
    opa_c = np.asarray(c.sections["OPAC"], dtype=np.float64).reshape(-1)
    dt_c = t_probe[None, :] - mut_c[:, None]
    pos_gpu = pos0_c[:, None, :] + mot_c[:, None, :] * dt_c[:, :, None]
    alpha_gpu = opa_c[:, None] * np.exp(-0.5 * (dt_c / np.maximum(sgt_c, 1e-9)[:, None]) ** 2)

    e_pos = float(np.abs(pos_gpu - pos_ref).max())
    e_alpha = float(np.abs(alpha_gpu - alpha_ref).max())
    check("容器求值公式与 FreeTimeGS 文档公式一致（位置）", e_pos < 5e-3, f"max|Δ|={e_pos:.2e}")
    check("容器求值公式与 FreeTimeGS 文档公式一致（不透明度）", e_alpha < 5e-3,
          f"max|Δ|={e_alpha:.2e}")

    # ---------------------------------------------------------------- B
    print("\n[B] .4dgs → .ftgs.ply → .4dgs 可逆导出（Σ 用特征分解反解）")
    rt_ply = os.path.join(args.workdir, "roundtrip.ftgs.ply")
    ftgs.sections_to_ftgs(c.sections, c.header, duration=D, out_path=rt_ply)
    sections2, meta2 = ftgs.ftgs_to_sections(rt_ply, duration=D)
    c2 = ref.decode(ref.encode(sections2, num_points=meta2["num_points"],
                               sh_degree=meta2["sh_degree"], duration=D))
    for name in ("POS0", "MOTN", "MUT0", "SGMT"):
        same = np.array_equal(np.asarray(c.sections[name], dtype=np.float32),
                              np.asarray(c2.sections[name], dtype=np.float32))
        check(f"{name} 往返逐位相同", same)
    e_cov = rel_err(c2.sections["COV6"], c.sections["COV6"])
    check("COV6（Σ）往返相对误差 < 1e-5", e_cov < 1e-5, f"{e_cov:.2e}")
    check("motion.bin 往返逐字节相同",
          ref.to_motion_bin(c.sections) == ref.to_motion_bin(c2.sections))

    # ---------------------------------------------------------------- A2
    print("\n[A2] 真实资产闭环：婚礼 400k 容器 → .ftgs.ply → 容器")
    real_path0 = os.path.join(HERE, "out", "native4d-wedding.4dgs")
    if not os.path.exists(real_path0):
        print("  (跳过：先跑 verify/check_4dgs_container.py)")
    else:
        rc0 = ref.decode(open(real_path0, "rb").read())
        D0 = float(rc0.header.duration)
        p_rt = os.path.join(args.workdir, "wedding.ftgs.ply")
        ftgs.sections_to_ftgs(rc0.sections, rc0.header, duration=D0, out_path=p_rt)
        sec_rt, meta_rt = ftgs.ftgs_to_sections(p_rt, duration=D0)
        rc_rt = ref.decode(ref.encode(sec_rt, num_points=meta_rt["num_points"],
                                      sh_degree=meta_rt["sh_degree"], duration=D0))
        print(f"  {p_rt}  {os.path.getsize(p_rt)/1e6:.2f} MB · {meta_rt['num_points']} 点")
        for name in ("POS0", "MOTN", "MUT0", "SGMT", "SH0C"):
            same = np.array_equal(np.asarray(rc0.sections[name], np.float32),
                                  np.asarray(rc_rt.sections[name], np.float32))
            check(f"真实资产 {name} 往返逐位相同", same)
        e_op = float(np.abs(np.asarray(rc_rt.sections["OPAC"], np.float64)
                            - np.asarray(rc0.sections["OPAC"], np.float64)).max())
        check("真实资产 OPAC 往返误差 <1e-5（仅 logit/f32 存储误差）", e_op < 1e-5, f"{e_op:.2e}")
        e_cov0 = rel_err(rc_rt.sections["COV6"], rc0.sections["COV6"])
        check("真实资产 COV6（Σ）往返相对误差 < 1e-5", e_cov0 < 1e-5, f"{e_cov0:.2e}")
        check("真实资产 motion.bin 往返逐字节相同",
              ref.to_motion_bin(rc0.sections) == ref.to_motion_bin(rc_rt.sections))

    # ---------------------------------------------------------------- C
    print(f"\n[C] 逐帧序列拟合（{args.frames} 帧，合成真值）")
    frame_dir = os.path.join(args.workdir, f"frames_{args.frames}")
    os.makedirs(frame_dir, exist_ok=True)
    t = np.linspace(0.0, D, args.frames)
    pos_seq, alpha_seq = sample_sequence(truth, t)
    for k in range(args.frames):
        write_3dgs_frame(os.path.join(frame_dir, f"time_{k:05d}.ply"),
                         pos_seq[:, k, :], alpha_seq[:, k], truth)

    files = seq._list_frames(frame_dir)
    sections3, meta3 = seq.fit_sequence(files, duration=D)
    print(f"  拟合产出 {meta3['num_points']} 点 · 从未可见 "
          f"{meta3['stats']['points_never_visible']} · 恒活跃 "
          f"{meta3['stats']['points_always_active']}")

    for name, want, tol in (("MOTN", truth["motion"], 0.02),
                            ("MUT0", truth["mu_t"], 0.005),
                            ("SGMT", truth["sigma_t"], 0.05),
                            ("POS0", truth["pos0"], 0.01)):
        # tol 为相对误差中位阈值
        got = np.asarray(sections3[name], dtype=np.float64)
        e = rel_err(got, want)
        check(f"拟合 {name} 相对误差中位 < {tol}", e < tol, f"{e:.3%}")

    # ---------------------------------------------------------------- C2
    print("\n[C2] 帧数扫描：σt 何时可辨识（确定 MIN_FRAMES_FOR_SIGMA）")
    print("   K    σt 相对误差中位   motion 相对误差中位   muT 绝对误差中位")
    sweep = {}
    for k in (2, 3, 4, 5, 6, 8, 12, 16, 20):
        d = os.path.join(args.workdir, f"sweep_{k}")
        os.makedirs(d, exist_ok=True)
        tk = np.linspace(0.0, D, k)
        ps, al = sample_sequence(truth, tk)
        for i in range(k):
            write_3dgs_frame(os.path.join(d, f"time_{i:05d}.ply"), ps[:, i, :], al[:, i], truth)
        s, _m = seq.fit_sequence(seq._list_frames(d), duration=D, allow_few_frames=True)
        e_sig = rel_err(s["SGMT"], truth["sigma_t"])
        e_mot = rel_err(s["MOTN"], truth["motion"])
        e_mut = float(np.median(np.abs(np.asarray(s["MUT0"], np.float64) - truth["mu_t"])))
        sweep[k] = (e_sig, e_mot, e_mut)
        print(f"  {k:2d}        {e_sig:6.2%}              {e_mot:6.2%}"
              f"                {e_mut:6.4f}s")
    good = [k for k, v in sweep.items() if v[0] < 0.10]
    check(f"σt 误差 <10% 的最小帧数 = {min(good) if good else '无'}，"
          f"MIN_FRAMES_FOR_SIGMA={seq.MIN_FRAMES_FOR_SIGMA} 不小于它",
          bool(good) and seq.MIN_FRAMES_FOR_SIGMA >= min(good))
    check("K=2 时 σt 不可辨识（误差 >30%）", sweep[2][0] > 0.30, f"{sweep[2][0]:.1%}")
    expect_error("K=2 直接拟合未加 --allow-few-frames 必须拒绝",
                 lambda: seq.fit_sequence(seq._list_frames(os.path.join(args.workdir, "sweep_2")),
                                          duration=D))

    # ---------------------------------------------------------------- C3
    print("\n[C3] 真实资产采样密度实验（婚礼 400k，σT 中位 0.045s / 时长 11s）")
    real_path = os.path.join(HERE, "out", "native4d-wedding.4dgs")
    if not os.path.exists(real_path):
        print("  (跳过：先跑 verify/check_4dgs_container.py 生成 " + real_path + ")")
    else:
        rc = ref.decode(open(real_path, "rb").read())
        D_r = float(rc.header.duration)
        n_all = rc.header.num_points
        rng = np.random.default_rng(5)
        sel = np.sort(rng.choice(n_all, size=min(50000, n_all), replace=False))
        p0 = np.asarray(rc.sections["POS0"], np.float64)[sel]
        mo = np.asarray(rc.sections["MOTN"], np.float64)[sel]
        mu = np.asarray(rc.sections["MUT0"], np.float64).reshape(-1)[sel]
        sg = np.asarray(rc.sections["SGMT"], np.float64).reshape(-1)[sel]
        op = np.asarray(rc.sections["OPAC"], np.float64).reshape(-1)[sel]
        # 只统计「真实有窄时间窗」的点（σT∈[0.01,0.5]），恒活跃点不算分
        valid = (sg > 0.01) & (sg < 0.5)
        print(f"  参与统计 {valid.sum()} / {len(sel)} 点（σT∈[0.01,0.5]）· 时长 {D_r}s")
        print("    K   帧间隔    可见帧数中位  单帧可见占比   σt 相对误差中位   motion 误差中位  不可辨识占比")
        for K in (16, 32, 64, 128, 256):
            tk = np.linspace(0.0, D_r, K)
            dt = tk[None, :] - mu[:, None]
            # 注意变量名不要与 [C] 的 pos_seq/alpha_seq 冲突（同函数作用域，会被覆盖）
            pos_rc = p0[:, None, :] + mo[:, None, :] * dt[:, :, None]
            alpha_rc = op[:, None] * np.exp(-0.5 * (dt / np.maximum(sg, 1e-9)[:, None]) ** 2)
            fit = seq.fit_kinematics(pos_rc, alpha_rc, tk, duration=D_r)
            got_sg = fit["sigma_t"][valid]
            want_sg = sg[valid]
            # 「解出来了」≠「解对了」。只在中位数上比相对误差会**幸存者偏差**：
            # 大量点被解成 σt=0（只出现在一帧里，二阶矩退化），它们被 ok 掩码排除，
            # 剩下的少数点误差自然好看，于是「明显不可辨识」反而判绿。
            # 所以主判据用「不可辨识占比」＝解成 0 或相对误差 >50% 的点占比，
            # 中位误差只作为辅助显示。
            ok = got_sg > 0
            e_sg = (float(np.median(np.abs(got_sg[ok] - want_sg[ok]) / want_sg[ok]))
                    if ok.any() else float("inf"))
            e_mo = rel_err(fit["motion"][valid], mo[valid])
            nvis = fit["stats"]["visible_frames_median"]
            single = fit["stats"]["points_single_frame"] / len(sel)
            bad = (got_sg <= 0) | (np.abs(got_sg - want_sg) / want_sg > 0.5)
            frac_bad = float(bad.mean()) if bad.size else 1.0
            print(f"  {K:4d}  {D_r/K:6.3f}s  {nvis:10.1f}  {single:11.1%}"
                  f"  {e_sg:15.1%}  {e_mo:13.2%}  {frac_bad:12.1%}")
            if K == 16:
                check("K=16（帧间隔 ≫ σT）时必须暴露不可辨识",
                      frac_bad > 0.3,
                      f"不可辨识占比 {frac_bad:.1%}（含解成 σt=0 的 {single:.1%}）· 幸存点误差 {e_sg:.0%}")
            if K == 256:
                check("K=256（帧间隔≈σT）时 σt 误差 <10%", e_sg < 0.10, f"{e_sg:.1%}")
        print("  结论：逐帧序列拟合要求 帧间隔 ≲ σT（约 K ≥ 4×duration/σT）；"
              "否则 σT 退化为帧间隔、无法还原原模型的生灭节奏。")

    # ---------------------------------------------------------------- D
    print("\n[D] 阴性对照")

    # E1 帧序打乱：时间戳仍按顺序递增，但画面内容顺序被打乱
    d_sh = os.path.join(args.workdir, "shuffled")
    os.makedirs(d_sh, exist_ok=True)
    rng = np.random.default_rng(123)
    perm = rng.permutation(args.frames)
    for i, src in enumerate(perm):
        write_3dgs_frame(os.path.join(d_sh, f"time_{i:05d}.ply"),
                         pos_seq[:, src, :], alpha_seq[:, src], truth)
    s_sh, _ = seq.fit_sequence(seq._list_frames(d_sh), duration=D)
    e_sh_sig = rel_err(s_sh["SGMT"], truth["sigma_t"])
    e_sh_mot = rel_err(s_sh["MOTN"], truth["motion"])
    check("E1 帧序打乱后判据必须变红（σt 或 motion 误差超阈）",
          e_sh_sig > 0.10 or e_sh_mot > 0.05,
          f"σt={e_sh_sig:.1%} motion={e_sh_mot:.1%}")

    # E2 时间单位误用：把 duration 传成 1.0（当秒用）
    s_du, _ = seq.fit_sequence(seq._list_frames(frame_dir), duration=1.0)
    e_du = float(np.median(np.abs(np.asarray(s_du["MUT0"], np.float64) - truth["mu_t"])))
    check("E2 时长单位误用（D=4 传成 1）后 muT 必须偏离 >0.5s", e_du > 0.5,
          f"中位偏差 {e_du:.3f}s")

    # E3 非法 time_units
    bad = os.path.join(args.workdir, "bad_units.ftgs.ply")
    props, comments, _fmt = ftgs.read_ply(ftgs_path)
    ftgs.write_ply(bad, props, comments=[
        "ftgs_version 1", "time_units seconds", "sh_degree 1", "use_velocity 1",
        "min_duration 0.02", "opacity_floor 0.0001",
    ], order=list(props))
    expect_error("E3 time_units=seconds（未定义）必须拒绝",
                 lambda: ftgs.ftgs_to_sections(bad, duration=D))

    # E4 opacity 二次 sigmoid：把已线性化的值再当 logit 走一遍
    dbl = os.path.join(args.workdir, "double_sigmoid.ftgs.ply")
    props2, comments2, _ = ftgs.read_ply(ftgs_path)
    props2 = dict(props2)
    # 把「线性值」直接写进本该放 logit 的列：导入端再 sigmoid 一次 = 双重 sigmoid
    props2["opacity"] = ftgs._sigmoid(props2["opacity"])
    ftgs.write_ply(dbl, props2, comments=[
        "ftgs_version 1", "time_units normalized", "sh_degree 1", "use_velocity 1",
        "min_duration 0.02", "opacity_floor 0.0001",
    ], order=list(props2))
    sec_d, _ = ftgs.ftgs_to_sections(dbl, duration=D)
    e_op = float(np.abs(np.asarray(sec_d["OPAC"], np.float64) - truth["opacity"]).max())
    check("E4 opacity 二次 sigmoid 必须被察觉（误差 >0.05）", e_op > 0.05,
          f"max|Δ|={e_op:.3f}")

    print("\n" + "=" * 78)
    if _failures:
        print(f"FAILED · {len(_failures)} 项：{_failures}")
        return 1
    print("ALL GREEN · 平台导入（.ftgs.ply 直映 + 序列拟合）全部判据通过")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
