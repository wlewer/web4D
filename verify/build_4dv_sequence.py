"""把一个多段 4DV 案例构建成「分段流式」资产包（全片播放用）。

产物：
  public/models/sequences/<slug>/NN.onnx + NN.motion.bin   （每段 800k 点、窗口裁剪、native4d）
  public/models/sequences/<slug>.json                      （清单：duration + 每段 start/dur/asset/motion）

时间语义：每段 μT 是段内局部时间，播放时引擎传 t_local = t_abs - start；
常显哨兵（σT 极大）保留并清零哨兵运动，见 clip_window_npz.py。

用法：
  python verify/build_4dv_sequence.py --case cat [--n 800000] [--only 0,1]
"""
import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DV = ROOT / "4dv-local"
MANIFEST = DV / "api" / "v1" / "viewer-4dv.json"
MODELS = ROOT / "4dgs-viewer" / "public" / "models"
PY = ROOT / ".venv" / "Scripts" / "python.exe"


def slug(case: str) -> str:
    return re.sub(r"[^a-z0-9]", "", case.lower())


def _case_dir_name(case: str) -> str:
    return {"timtalk": "tim_talking", "ysjf-sjg": "nunchaku"}.get(case, case)


def run(cmd: list, label: str) -> None:
    """跑子步骤；失败时把 stdout/stderr 尾部打出来（以前 DEVNULL 把根因吞掉了）。"""
    r = subprocess.run([str(x) for x in cmd], cwd=ROOT, capture_output=True,
                       text=True, encoding="utf-8", errors="replace")
    if r.returncode != 0:
        tail = (r.stdout or "").splitlines()[-12:] + (r.stderr or "").splitlines()[-12:]
        raise SystemExit(f"{label} failed (rc={r.returncode})" + chr(10) + chr(10).join(tail))


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--case", required=True)
    ap.add_argument("--n", type=int, default=800000)
    ap.add_argument("--only", default="", help="只构建这些段号，如 0,1")
    ap.add_argument("--no-shared-norm", action="store_true",
                    help="关闭全序列共享归一化（默认共享：段间同尺度/同中心，换段不跳变）")
    ap.add_argument("--sigma-max", default="0.6",
                    help="σT 显示上限（秒）：>0.6 的长寿命点在窗口外形成幽灵雾刺（实测）；>50s 的常显哨兵不受影响")
    ap.add_argument("--max-scale", default="0.05",
                    help="离群 splat 过滤阈值（世界单位）：timtalk 0.5%% 点 scale≥0.1（max 8.59）是白碎片源")
    ap.add_argument("--opacity-gain", default="1.2", help="不透明度增益")
    ap.add_argument("--sh-source", default="auto",
                    help="透传给 make_real4dgs_onnx：auto/none/PLY 路径（timtalk_t1 源无 element sh 时用 none）")
    a = ap.parse_args()

    items = json.loads(MANIFEST.read_text(encoding="utf-8"))["data"]["items"]
    it = next((x for x in items if x.get("config_name") == a.case), None)
    if not it:
        raise SystemExit(f"清单里没有案例 {a.case}")
    highs = [x.strip() for x in str(it.get("highPlyPath") or "").split(",") if x.strip()]
    to = [v.strip() for v in str(it.get("timeOption") or "").split(",") if v.strip()]
    starts = [float(v) for v in to[0::2]]
    durs = [float(v) for v in to[1::2]]
    # 个别案例（new_jazz）高清文件 7 个但 timeOption 只给 6 对 → 只流式官方覆盖的段，
    # 多出的 PLY 不参与（否则 starts[i] 越界，整个案例构建失败）。
    n_segs = min(len(highs), len(starts), len(durs))
    highs, starts, durs = highs[:n_segs], starts[:n_segs], durs[:n_segs]
    if not durs:
        raise SystemExit("该案例没有 timeOption，不属于多段时间片")
    only = {int(x) for x in a.only.split(",") if x.strip()} if a.only else None

    out_dir = MODELS / "sequences" / slug(a.case)
    out_dir.mkdir(parents=True, exist_ok=True)
    npz_dir = ROOT / "verify" / "out" / "seq"

    segs = []
    shared = None  # (center_str, extent) 由第 0 段裁剪后的 pos0 计算
    for i, high in enumerate(highs):
        start, dur = starts[i], durs[i]
        name = f"{i:02d}"
        onnx = out_dir / f"{name}.onnx"
        motion = out_dir / f"{name}.motion.bin"
        if only is not None and i not in only:
            segs.append({"start": start, "dur": dur, "asset": f"{slug(a.case)}/{name}.onnx",
                         "motion": f"{slug(a.case)}/{name}.motion.bin"})
            continue
        # 官方清单里段路径有三种写法：绝对 /4dgs/...、相对 4dgs/...、只写 00.c.ply。
        # 逐个候选解析（同后端 _source_ply 的兜底逻辑），否则 timtalk_t1 会解析成 4dv-local/00.c.ply。
        rel = high.lstrip("/")
        cands = [DV / rel]
        if not rel.startswith("4dgs/"):
            cands.append(DV / "4dgs" / rel)
            cands.append(DV / "4dgs" / "demo" / _case_dir_name(a.case) / rel)
        src = next((c for c in cands if c.exists()), cands[-1])
        if not src.exists():
            raise SystemExit(f"段文件缺失：{src}")
        npz = npz_dir / f"{slug(a.case)}-{name}.npz"
        win = npz_dir / f"{slug(a.case)}-{name}-win.npz"
        print(f"[{a.case} {name}] decode {src.name} -> {npz.name}", flush=True)
        run([PY, "verify/decode_4dv_ply.py", str(src.relative_to(ROOT)),
             "--out", str(npz.relative_to(ROOT))], f"decode 段 {name}")
        print(f"[{a.case} {name}] clip 0..{dur}s", flush=True)
        run([PY, "verify/clip_window_npz.py", "--npz", str(npz.relative_to(ROOT)),
             "--out", str(win.relative_to(ROOT)), "--t0", "0", "--t1", str(dur),
             "--sigma-max", a.sigma_max, "--n", str(a.n)], f"clip 段 {name}")
        print(f"[{a.case} {name}] export onnx+motion", flush=True)
        # 全序列共享归一化：段间独立 robust 归一化会让 jazz 出现 22% 尺度突变（实测），
        # 换段时画面跳缩放/移位。统一用第 0 段（裁剪后）的 p1..p99 中心与最大边长为基准。
        if shared is None and not a.no_shared_norm:
            import numpy as _np
            # Windows：npz 句柄不关会让后面的 unlink 抛 WinError 32（实测 build 在段 0 中止）
            with _np.load(win) as _d:
                _P = _d["pos0"].astype(_np.float64)
            _lo = _np.percentile(_P, 1, axis=0)
            _hi = _np.percentile(_P, 99, axis=0)
            _c = (_lo + _hi) / 2.0
            shared = (f"{_c[0]:.9g},{_c[1]:.9g},{_c[2]:.9g}", float(_np.max(_hi - _lo)))
            print(f"[{a.case}] shared norm center={shared[0]} extent={shared[1]:.4f}", flush=True)
        # 负数开头的值会被 argparse 当成选项（cat center x 为负）→ 必须用 = 形式
        extra = [] if (shared is None or a.no_shared_norm) else [
            f"--norm-center={shared[0]}", f"--norm-extent={shared[1]:.9g}"]
        run([PY, "verify/make_real4dgs_onnx.py", "--npz", str(win.relative_to(ROOT)),
             "--out", str(onnx.relative_to(ROOT)), "--n", str(a.n), "--span", str(dur),
             "--start", "0", "--max-scale", a.max_scale, "--dt-clamp", "100",
             "--opacity-gain", a.opacity_gain, "--native4d", "--compact-color",
             "--sh-source", a.sh_source,
             "--motion-out", str(motion.relative_to(ROOT))] + extra, f"export 段 {name}")
        npz.unlink(missing_ok=True)
        win.unlink(missing_ok=True)
        segs.append({"start": start, "dur": dur,
                     "asset": f"{slug(a.case)}/{name}.onnx",
                     "motion": f"{slug(a.case)}/{name}.motion.bin"})
        print(f"[{a.case} {name}] done start={start} dur={dur} {onnx.stat().st_size//1048576}MB", flush=True)

    manifest = {"v": 1, "case": a.case, "slug": slug(a.case),
                "duration": sum(durs), "segments": segs}
    mf = MODELS / "sequences" / f"{slug(a.case)}.json"
    mf.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"manifest -> {mf} ({len(segs)} segs, {manifest['duration']}s)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
