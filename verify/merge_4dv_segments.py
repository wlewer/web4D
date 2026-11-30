"""把同一案例的多个 .c.ply 分段合并成一个 npz（静态场景 / 时间片分段用）。

rocket 的 timeOption = 0,5,5,5,...,30,4：7 段各覆盖 5s 时间片，官方按时间流式加载。
静态场景做"完整模型"时把 7 段几何并集成一份（不重复入场即可），配合
--const-visible 让所有点在整条时间轴常显（相机轨迹负责运动观感）。
"""
import argparse
import glob
import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
import decode_4dv_ply as D

KEYS = ["pos0", "quat", "scale", "rgb", "sh0", "opacity", "motion", "muT", "sigmaT", "cov6"]


def _vertex_count(path: str) -> int:
    """只读头部拿点位数（避免整文件读入）。"""
    with open(path, "rb") as f:
        head = f.read(4096)
    import re
    m = re.search(rb"element vertex (\d+)", head)
    if not m:
        raise RuntimeError(f"header 缺 element vertex: {path}")
    return int(m.group(1))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--glob", required=True, help="如 'runtime/4dv/4dgs/demo/rocket/80w+sh3/*.c.ply'")
    ap.add_argument("--out", required=True)
    ap.add_argument("--max-points", type=int, default=0, help=">0 时最终均匀采样到该点数")
    ap.add_argument("--time-option", default="",
                    help="官方 timeOption（如 '0,5,5,5,10,5'）：每段 μT 加上其起始秒，恢复全局时间")
    ap.add_argument("--window-clip", action="store_true",
                    help="把每段 μT 钳到其 [start,start+dur] 窗口，并把 σT 收到窗口内——"
                         "等效原厂 isSubSegmentActive（避免其它时间片的点常显/漂移）")
    a = ap.parse_args()

    files = sorted(glob.glob(a.glob))
    if not files:
        raise SystemExit(f"没有匹配文件: {a.glob}")
    starts: list[float] = []
    durs: list[float] = []
    if a.time_option:
        vals = [float(x) for x in a.time_option.split(",") if x.strip()]
        starts = vals[0::2][: len(files)]
        durs = vals[1::2][: len(files)]
    counts = [_vertex_count(f) for f in files]
    total_all = sum(counts)
    parts = []
    for i, f in enumerate(files):
        quota = None
        if a.max_points:
            quota = max(1, int(round(a.max_points * counts[i] / total_all)))
        d = D.decode(f, sample=quota)
        s0 = starts[i] if i < len(starts) else 0.0
        d0 = durs[i] if i < len(durs) else 5.0
        mu = d["muT"] + s0
        if a.window_clip and d0 > 0:
            mu = np.clip(mu, s0, s0 + d0)
            d["sigmaT"] = np.minimum(d["sigmaT"], max(d0 * 0.4, 0.2)).astype(d["sigmaT"].dtype)
        if s0:
            d["muT"] = mu.astype(d["muT"].dtype)
        parts.append(d)
        print(f"  {Path(f).name}: {len(d['pos0'])} pts  muT=[{d['muT'].min():.2f},{d['muT'].max():.2f}]", flush=True)

    keys = list(KEYS)
    if all("sh_rest" in p for p in parts):
        keys.append("sh_rest")
    out = {k: np.concatenate([p[k] for p in parts]) for k in keys}
    N = len(out["pos0"])
    idx = np.arange(N)
    if a.max_points and a.max_points < N:
        idx = np.linspace(0, N - 1, a.max_points).astype(np.int64)
    final = {k: v[idx] for k, v in out.items()}
    meta = {
        "source": a.glob, "segments": [str(Path(f).name) for f in files],
        "merged_points": int(N), "sampled": int(len(idx)),
        "muT_range": [float(final["muT"].min()), float(final["muT"].max())],
        "color_mode": "sh",
    }
    out_path = Path(a.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(a.out, **final, meta=json.dumps(meta, ensure_ascii=False))
    print(f"merged {len(files)} segments -> {N} pts, sampled {len(idx)} -> {a.out}")


if __name__ == "__main__":
    main()
