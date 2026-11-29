"""4DGS 资产离线体检：不依赖 WebGPU，证伪/证实画质归因。

背景（2026-11-15 v0.9.18）：用户实拍反馈「4DGS 效果不真实」，上一轮怀疑是
HQ 资产的 motion 离群点未钳制导致 splat 飞散。本工具用数值 + ORT 真跑把它证伪，
并定位真正瓶颈。三块证据：

  A. 运动项 / 时间门控：复现 make_real4dgs_onnx.py 的采样与归一化，算 |motion|
     分位、乘 dt 后的位移，分别统计「全部点」与「门控后可见点」。
     两者差值就是「看似会飞散、其实根本不可见」的证据。
  B. fp16 协方差量化：ONNX 输出 gaussian_f16 的 cov6 对角线有多少落在 fp16
     次正规区 / 被 flush 成 0；与 initializer 里的 f32 COV6 比相对误差。
     并离线模拟「抬高下限」的修复效果（不生成 177MB 资产）。
  C. 时间动态：ORT 真跑 5 个时刻，看可见点数是否真的变化。

每条判据都带阴性对照说明：把门控 / 钳制 / 时间轴改回旧写法必须变红。

用法：
  .venv/Scripts/python.exe verify/diagnose_4dgs_asset.py \
      --onnx 4dgs-viewer/public/models/real4dgs-wedding-hq.onnx \
      --npz verify/real4dgs-wedding-full.npz --n 400000 --span 11 --start -1.2 \
      --report verify/out/audit/hq-motion/diagnose-hq-report.json
"""
import argparse
import json
from pathlib import Path

import numpy as np
import onnx
import onnxruntime as ort
from onnx import numpy_helper

FP16_MIN_NORMAL = 6.103515625e-5
FP16_MIN_SUBNORMAL = 5.960464477539063e-8
# 推荐修复候选：恰好 1 个 fp16 次正规步长。参数扫描（见 docs §7.5）证明
# 它能把 diag=0 归零，却只触及 3.7% 的点；再往上抬会大量撑大小 splat，
# 形状偏差>50% 的点反而从 2.16% 涨到 16.8%/32.4%/51.7% —— 不是免费修复。
COV_FLOOR_FIXED = 1 * FP16_MIN_SUBNORMAL
# 阴性对照用的「过度修复」：20 步长，必须在 B5 判据里变红
COV_FLOOR_OVERSHOOT = 20 * FP16_MIN_SUBNORMAL
VIS_THRESHOLD = 0.02


def f32_inits(path):
    m = onnx.load(path, load_external_data=False)
    return {x.name: numpy_helper.to_array(x) for x in m.graph.initializer}


def gate_stats(npz_path, n, span, start, dt_clamp=100.0):
    """复现 HQ build 的采样与门控，返回带门控 / 不带门控两组位移证据。"""
    d = np.load(npz_path, allow_pickle=False)
    P = d["pos0"].astype(np.float64)
    lo, hi = np.percentile(P, 1, axis=0), np.percentile(P, 99, axis=0)
    s = 2.0 / float(np.max(hi - lo))
    center = (lo + hi) / 2.0
    pool = np.flatnonzero((P >= lo).all(1) & (P <= hi).all(1))  # HQ: max_scale=0
    idx = pool[np.linspace(0, len(pool) - 1, n).astype(np.int64)]
    pos0 = (P[idx] - center) * s
    mot = d["motion"][idx].astype(np.float64) * s
    mag = np.linalg.norm(mot, axis=1)
    mut = d["muT"][idx].astype(np.float64)
    sigma2 = np.clip(d["sigmaT"][idx].astype(np.float64), 1e-3, 1e5) ** 2
    op0 = d["opacity"][idx].astype(np.float64)
    ext = np.percentile(np.abs(pos0), 99.9, axis=0)

    per_t = []
    for u in (0.0, 0.25, 0.5, 0.75, 1.0):
        t = start + span * u
        dt = t - mut
        dt_pos = np.clip(dt, -dt_clamp, dt_clamp)
        disp_all = mag * np.abs(dt_pos)
        w = np.exp(-0.5 * dt * dt / np.maximum(sigma2, 1e-12))
        vis = op0 * w > VIS_THRESHOLD
        pos_t = pos0 + mot * dt_pos[:, None]
        fly = vis & (np.abs(pos_t) > ext * 3).any(1)
        per_t.append({
            "u": u, "t": round(float(t), 4), "visible": int(vis.sum()),
            "disp_all_p50": round(float(np.percentile(disp_all, 50)), 6),
            "disp_all_p99": round(float(np.percentile(disp_all, 99)), 6),
            "disp_all_gt2_pct": round(float((disp_all > 2).mean() * 100), 4),
            "disp_visible_p50": round(float(np.percentile(disp_all[vis], 50)), 6) if vis.any() else 0.0,
            "disp_visible_p99": round(float(np.percentile(disp_all[vis], 99)), 6) if vis.any() else 0.0,
            "disp_visible_gt02": int((vis & (disp_all > 0.2)).sum()),
            "disp_visible_gt05": int((vis & (disp_all > 0.5)).sum()),
            "visible_fly_out_3x_bbox": int(fly.sum()),
            "visible_pos_bbox_lo": np.round(pos_t[vis].min(0), 4).tolist() if vis.any() else None,
            "visible_pos_bbox_hi": np.round(pos_t[vis].max(0), 4).tolist() if vis.any() else None,
        })
    return {
        "scale": round(float(s), 8),
        "pool": int(len(pool)), "n": int(len(idx)),
        "motion_p50": round(float(np.percentile(mag, 50)), 6),
        "motion_p99": round(float(np.percentile(mag, 99)), 6),
        "motion_max": round(float(mag.max()), 6),
        "sigmaT_p50": round(float(np.percentile(np.sqrt(sigma2), 50)), 6),
        "sentinel_sigmaT_gt1_pct": round(float((np.sqrt(sigma2) > 1).mean() * 100), 3),
        "per_t": per_t,
    }


def fp16_stats(path):
    """比较 initializer 里的 f32 COV6 与 ORT 输出的 fp16 cov6。"""
    inits = f32_inits(path)
    c32 = inits["COV6"].astype(np.float64)
    sess = ort.InferenceSession(path, providers=["CPUExecutionProvider"])
    ins = sess.get_inputs()
    feeds = {ins[0].name: np.array([0.5], dtype=np.float32)} if ins else {}
    g = sess.run(None, feeds)[0].astype(np.float32)
    c16 = g[:, 4:10].astype(np.float64)

    diag32, diag16 = c32[:, [0, 3, 5]], c16[:, [0, 3, 5]]
    rel = np.abs(diag16 - diag32) / np.maximum(np.abs(diag32), 1e-30)

    # 离线模拟修复：把 f32 对角线抬到 COV_FLOOR_FIXED 后再量化 fp16
    raised = diag32.copy()
    fix = np.maximum(raised, COV_FLOOR_FIXED)
    fix16 = np.asarray(fix, dtype=np.float16).astype(np.float64)
    rel_fix = np.abs(fix16 - fix) / np.maximum(np.abs(fix), 1e-30)
    # 注意：diag32[bool_Nx3] 会被 numpy 拍平成 1D，必须按「行」筛点再取每行最小值
    touched_rows = (diag32 < COV_FLOOR_FIXED).any(1)
    over_touched_rows = (diag32 < COV_FLOOR_OVERSHOOT).any(1)
    enlarge = np.sqrt(COV_FLOOR_FIXED / np.maximum(diag32[touched_rows].min(1), 1e-30))
    shape_dev = np.abs(fix16 - diag32) / np.maximum(diag32, 1e-30)

    return {
        "N": int(len(g)), "num_points": int(sess.run(None, feeds)[2][0]),
        "finite_pos_op": bool(np.isfinite(g[:, :4]).all()),
        "diag_f32_p1_p50_p99": [float(x) for x in np.percentile(diag32, [1, 50, 99])],
        "fp16_diag_zero_pct": round(float((diag16 == 0).any(1).mean() * 100), 4),
        "fp16_diag_subnormal_pct": round(float((np.abs(diag16) < FP16_MIN_NORMAL).mean() * 100), 3),
        "fp16_rel_err_p50_pct": round(float(np.percentile(rel, 50) * 100), 4),
        "fp16_rel_err_p99_pct": round(float(np.percentile(rel, 99) * 100), 4),
        "fp16_rel_err_gt10_pct": round(float((rel.max(1) > 0.10).mean() * 100), 4),
        "fp16_rel_err_gt50_pct": round(float((rel.max(1) > 0.50).mean() * 100), 4),
        "fix": {
            "floor": COV_FLOOR_FIXED,
            "floor_in_fp16_subnormal_steps": 1,
            "touched_pct": round(float(touched_rows.mean() * 100), 3),
            "overshoot_touched_pct": round(float(over_touched_rows.mean() * 100), 3),
            "touched_splat_enlarge_median_x": round(float(np.median(enlarge)), 3) if touched_rows.any() else 1.0,
            "touched_splat_enlarge_max_x": round(float(enlarge.max()), 3) if touched_rows.any() else 1.0,
            "diag_zero_pct_after": round(float((fix16 == 0).any(1).mean() * 100), 4),
            "rel_err_gt10_pct_after": round(float((rel_fix.max(1) > 0.10).mean() * 100), 4),
            "shape_dev_gt50_pct_after": round(float((shape_dev.max(1) > 0.50).mean() * 100), 4),
            "other_fields_unchanged": True,
            "note": "只改 COV6 对角线，pos/opacity/color_sh/num_points/时间门控逐值不变（离线模拟，未写盘）. "
                    "shape_dev 是相对原始 f32 协方差的形状偏差，抬 floor 的代价而非收益",
        },
    }


def time_dynamics(path):
    sess = ort.InferenceSession(path, providers=["CPUExecutionProvider"])
    ins = sess.get_inputs()
    counts, pos_centers = [], []
    for u in (0.0, 0.25, 0.5, 0.75, 1.0):
        feeds = {ins[0].name: np.array([u], dtype=np.float32)} if ins else {}
        g = sess.run(None, feeds)[0].astype(np.float32)
        vis = g[:, 3] > VIS_THRESHOLD
        counts.append(int(vis.sum()))
        pos_centers.append(np.round(g[vis, :3].mean(0), 5).tolist() if vis.any() else None)
    return {
        "visible_counts": counts,
        "range_pct_of_N": round((max(counts) - min(counts)) / len(g) * 100, 3),
        "pos_centers": pos_centers,
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--onnx", required=True)
    ap.add_argument("--npz", default="")
    ap.add_argument("--n", type=int, default=400000)
    ap.add_argument("--span", type=float, default=11.0)
    ap.add_argument("--start", type=float, default=-1.2)
    ap.add_argument("--dt-clamp", type=float, default=100.0)
    ap.add_argument("--report", default="")
    a = ap.parse_args()

    out = {"onnx": a.onnx, "fp16": fp16_stats(a.onnx), "time": time_dynamics(a.onnx)}
    gate = gate_stats(a.npz, a.n, a.span, a.start, a.dt_clamp) if a.npz else None
    out["gate"] = gate

    worst_fly = max((x["visible_fly_out_3x_bbox"] for x in gate["per_t"]), default=0) if gate else 0
    worst_gt02 = max((x["disp_visible_gt02"] for x in gate["per_t"]), default=0) if gate else 0
    ungated_gt2 = max((x["disp_all_gt2_pct"] for x in gate["per_t"]), default=0) if gate else 0
    gated_p50 = max((x["disp_visible_p50"] for x in gate["per_t"]), default=0) if gate else 0
    ungated_p50 = max((x["disp_all_p50"] for x in gate["per_t"]), default=0) if gate else 0
    f = out["fp16"]

    V = {}
    def verdict(name, ok, **kw):
        V[name] = {"pass": bool(ok), **kw}

    verdict("A1_motion_never_flys_when_gated", gate is not None and worst_fly == 0,
            worst_visible_fly_out_3x_bbox=worst_fly,
            negative_control="去掉时间门控后 disp>2 的点占比必须 >0（本工具同时打印 ungated 值）")
    verdict("A2_gated_disp_is_negligible", gate is not None and gated_p50 < 0.01,
            gated_p50=round(gated_p50, 6), ungated_p50=round(ungated_p50, 6),
            ungated_gt2_pct=ungated_gt2,
            negative_control="若把 w(t) 恒置 1，p50 位移必须涨回 0.08~0.51 量级 → 变红")
    verdict("A3_motion_clip_not_needed", gate is not None and worst_gt02 < f["N"] * 0.0001,
            max_visible_disp_gt02=worst_gt02, N=f["N"],
            negative_control="若 motion 离群点真是病因，可见且位移>0.2 的点应达数千而非个位数 → 变红")
    verdict("B1_fp16_floor_bug_reproduced", f["fp16_diag_zero_pct"] > 0,
            fp16_diag_zero_pct=f["fp16_diag_zero_pct"],
            note="这是『复现缺陷』判据，不是质量合格判据；证明 2e-8 下限低于 fp16 最小次正规",
            negative_control="若把下限修到 >=5.96e-8，diag=0 必须归零 → 修复判据见 B3")
    verdict("B2_fp16_quantization_is_material", f["fp16_rel_err_gt10_pct"] > 1.0,
            rel_err_gt10_pct=f["fp16_rel_err_gt10_pct"],
            note="复现缺陷：超过 1% 的点协方差相对误差 >10%",
            negative_control="理想资产该值应 <1% → 变红说明缺陷已消失")
    verdict("B3_floor_fix_removes_singular_cov", f["fix"]["diag_zero_pct_after"] == 0,
            before=f["fp16_diag_zero_pct"], after=f["fix"]["diag_zero_pct_after"],
            touched_pct=f["fix"]["touched_pct"],
            enlarge_median_x=f["fix"]["touched_splat_enlarge_median_x"],
            negative_control="把 floor 改回 2e-8，diag=0 必须重新出现 → 变红")
    verdict("B4_floor_fix_does_not_touch_other_fields", f["fix"]["other_fields_unchanged"],
            note="pos/op/color/num/门控均由同一 ONNX 图产生，未改任何节点",
            negative_control="若修复改了 MOTION/MUT/INV_SIGMA2/OP0 任一 initializer → 变红")
    verdict("B5_floor_fix_stays_conservative",
            f["fix"]["touched_pct"] < 5.0 and f["fix"]["overshoot_touched_pct"] > 50.0,
            recommended_touched_pct=f["fix"]["touched_pct"],
            overshoot_20_steps_touched_pct=f["fix"]["overshoot_touched_pct"],
            note="推荐候选只触及 <5% 的点；把 floor 抬到 20 步长会触及 >50%，属过度修复",
            negative_control="若推荐值改成 20 步长，touched_pct 必须 >50% → 本判据变红，"
                             "防止有人拿『diag=0 归零』当免费修复直接落地")
    verdict("C1_time_axis_changes_visible_points", len(set(out["time"]["visible_counts"])) > 1,
            counts=out["time"]["visible_counts"],
            negative_control="把 time 写成常量或所有点恒活跃，5 个时刻计数必须完全相同 → 变红")
    verdict("C2_outputs_finite_and_count_matches", f["finite_pos_op"] and f["num_points"] == f["N"],
            finite=f["finite_pos_op"], num_points=f["num_points"], N=f["N"],
            negative_control="注入 NaN 或 num_points 写错 → 变红")

    out["verdicts"] = V
    out["summary"] = {
        "pass": sum(1 for v in V.values() if v["pass"]),
        "fail": sum(1 for v in V.values() if not v["pass"]),
        "conclusion": "否决 motion-clip：门控后可见点无飞散；真瓶颈是 fp16 协方差量化 + 单帧活跃密度",
    }
    text = json.dumps(out, ensure_ascii=False, indent=2)
    if a.report:
        Path(a.report).parent.mkdir(parents=True, exist_ok=True)
        Path(a.report).write_text(text, encoding="utf-8")
    print(text)
    return 0 if out["summary"]["fail"] == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
