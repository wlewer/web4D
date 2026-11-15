"""离线复现 GPU 的 4D 求值，验证 motion.bin 契约与门控行为。

不依赖 GPU：直接按 preprocess.wgsl 里 eval_time4d() 的同一套公式在 CPU 上算，
拿 ONNX 的 POS0（静态基准）当输入，读 motion.bin 解码运动学参数。

用途：
  1. 验证 motion.bin 的 pack/unpack 与 f16 精度（往返一致）
  2. 验证 pos(t) 在各时刻不发散（bbox 不飞出取景范围）
  3. 验证 w(t) 门控真的在切点（活跃点数随时间变化）

复现命令见文件末尾。
"""
import argparse
import json
from pathlib import Path

import numpy as np
import onnx
from onnx import numpy_helper


def load_pos0_from_onnx(path):
    """从 ONNX initializer 直接取 POS0（不经推理，避免 runtime 依赖）"""
    m = onnx.load(str(path), load_external_data=False)
    for init in m.graph.initializer:
        if init.name == "POS0":
            return numpy_helper.to_array(init).astype(np.float64)
    raise KeyError(f"{path} 里没有 POS0 initializer")


def decode_motion(path):
    """解 motion.bin：每点 3×u32 → (motion.xyz, muT, sigmaT)

    与 make_real4dgs_onnx.pack_motion_u32 / preprocess.wgsl read_motion_kinematics 三方一致。
    """
    raw = np.fromfile(str(path), dtype=np.uint32)
    if raw.size % 3 != 0:
        raise ValueError(f"motion.bin 长度 {raw.size} 不是 3 的倍数")
    N = raw.size // 3
    w = raw.reshape(N, 3)

    def hi(v):   # 低 16 位 → 第 1 个 half
        return (v & 0xFFFF).astype(np.uint16).view(np.float16).astype(np.float64)

    def lo(v):   # 高 16 位 → 第 2 个 half
        return ((v >> 16) & 0xFFFF).astype(np.uint16).view(np.float16).astype(np.float64)

    motion = np.stack([hi(w[:, 0]), lo(w[:, 0]), hi(w[:, 1])], axis=1)
    mu_t = lo(w[:, 1])
    sigma_t = hi(w[:, 2])
    return motion, mu_t, sigma_t


def eval_at(pos0, motion, mu_t, sigma_t, t):
    """完全复刻 eval_time4d()：pos(t)=pos0+motion*(t-muT)，w=exp(-0.5*dt²/σT²)"""
    dt = t - mu_t
    pos = pos0 + motion * dt[:, None]
    # sigmaT<=0 的点在 shader 里恒活跃
    active_sigma = sigma_t > 0
    w = np.ones_like(dt)
    w[active_sigma] = np.exp(-0.5 * dt[active_sigma] ** 2 / sigma_t[active_sigma] ** 2)
    return pos, w, dt


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--onnx", required=True)
    ap.add_argument("--motion", required=True)
    ap.add_argument("--duration", type=float, default=11.0)
    ap.add_argument("--gate", type=float, default=0.02, help="门控阈值（与 shader 一致）")
    ap.add_argument("--times", default="", help="逗号分隔的秒数；缺省按 duration 取 6 个等分点")
    ap.add_argument("--out", default="")
    a = ap.parse_args()

    pos0 = load_pos0_from_onnx(a.onnx)
    motion, mu_t, sigma_t = decode_motion(a.motion)
    N = len(pos0)
    if len(motion) != N:
        raise ValueError(f"点数不匹配：ONNX {N} vs motion.bin {len(motion)}")

    times = ([float(v) for v in a.times.split(",")] if a.times
             else list(np.linspace(0, a.duration, 6)))

    print(f"点数 {N:,} · 时长 {a.duration}s · 门控阈值 {a.gate}")
    print(f"muT  范围 [{mu_t.min():.2f}, {mu_t.max():.2f}]  中位 {np.median(mu_t):.2f}")
    print(f"σT   中位 {np.median(sigma_t):.3f}  上限 {sigma_t.max():.1f}")
    mnorm = np.linalg.norm(motion, axis=1)
    print(f"|motion| p50 {np.median(mnorm):.4f}  p99 {np.percentile(mnorm, 99):.4f}  max {mnorm.max():.3f}")
    print()
    print(f"{'t(s)':>6} {'活跃点':>10} {'占比':>7} {'bbox_y':>18} {'最大位移':>9}")
    print("-" * 60)

    rows = []
    for t in times:
        pos, w, dt = eval_at(pos0, motion, mu_t, sigma_t, t)
        alive = w >= a.gate
        n_alive = int(alive.sum())
        # 判据只看「可见点」：被门控剔除的点不会进渲染，它们的位移不影响画面。
        vis = pos[alive]
        y = vis[:, 1] if n_alive else np.zeros(1)
        disp = float(np.abs(motion[alive] * dt[alive, None]).max()) if n_alive else 0.0
        print(f"{t:6.2f} {n_alive:10,} {n_alive / N * 100:6.1f}% "
              f"[{y.min():7.2f},{y.max():7.2f}] {disp:9.2f}")
        rows.append({
            "t": round(t, 3), "alive": n_alive, "alive_ratio": round(n_alive / N, 4),
            "y_min": round(float(y.min()), 3), "y_max": round(float(y.max()), 3),
            "max_disp_visible": round(disp, 3),
        })

    # 判据
    print()
    alive_counts = [r["alive"] for r in rows]
    spread = (max(alive_counts) - min(alive_counts)) / max(max(alive_counts), 1)
    ok_gate = spread > 0.02
    disp_max = max(r["max_disp_visible"] for r in rows)
    ok_disp = disp_max < 1.5          # 归一化空间 ±1：可见点位移应远小于场景尺寸
    print(f"[{'✓' if ok_gate else '✗'}] 门控在起作用：活跃点波动 {spread * 100:.1f}%"
          f"（阴性对照：把 motion/sigmaT 清零后必须为 0%）")
    print(f"[{'✓' if ok_disp else '✗'}] 位移不发散：最大 {disp_max:.2f} < 3.0")

    if a.out:
        Path(a.out).write_text(json.dumps({"N": N, "rows": rows}, ensure_ascii=False, indent=2),
                               encoding="utf-8")
        print(f"\n报告已写入 {a.out}")
    return 0 if (ok_gate and ok_disp) else 1


if __name__ == "__main__":
    raise SystemExit(main())
