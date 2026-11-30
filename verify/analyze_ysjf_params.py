"""荧光舞转码参数 A/B：批量生成候选 ONNX + 离线渲染多时间点 + 量化对比。

输入 npz 由 decode_4dv_ply.py 从源 PLY 解码（中间产物，验证完即删）。
每项候选输出：可见点数、画面亮度、亮像素、相邻帧差异（真 4D 门控证据）。
"""
from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
PY = ROOT / ".venv/Scripts/python.exe"
NPZ = ROOT / "verify/out/ysjf-diag/hq-ysjf.npz"
OUT = ROOT / "verify/out/ysjf-diag"
TS = ["0.1", "0.5", "0.9"]

# name -> 额外参数。基线=现网参数；其余针对性修正三个根因：
#   ①T_START=-10 → 0  ②robust 全场景归一化 → focus 聚焦人物  ③窄门控提亮
CANDS = {
    "baseline": ["--span", "14.125", "--start", "-10", "--mode", "robust",
                 "--opacity-gain", "1.0"],
    "t0": ["--span", "4.2", "--start", "0", "--mode", "robust",
           "--opacity-gain", "1.0"],
    "focus4": ["--span", "4.2", "--start", "0", "--focus", "4",
               "--opacity-gain", "1.5"],
    "focus6": ["--span", "4.2", "--start", "0", "--focus", "6",
               "--opacity-gain", "2.0", "--sigma-clamp", "0.01"],
}


def run(args: list[str], timeout: int = 400) -> subprocess.CompletedProcess:
    return subprocess.run([str(PY)] + [str(x) for x in args],
                          capture_output=True, text=True, timeout=timeout)


def main() -> None:
    if not NPZ.exists():
        raise SystemExit(f"缺少 {NPZ}，请先 decode_4dv_ply.py")
    for name, extra in CANDS.items():
        onnx = OUT / f"cand-{name}.onnx"
        print(f"\n=== {name} ===", flush=True)
        r = run([ROOT / "verify/make_real4dgs_onnx.py", "--npz", NPZ, "--n", "300000",
                 "--dt-clamp", "0.2", "--sigma-clamp", "0", "--max-scale", "0",
                 "--out", onnx] + extra + ["--sh-source", "auto"])
        if r.returncode != 0:
            print("转码失败:", (r.stderr or "")[-400:])
            continue
        imgs = []
        for t in TS:
            png = OUT / f"cand-{name}-t{t}.png"
            rr = run([ROOT / "verify/render_onnx_preview.py", "--onnx", onnx,
                      "--t", t, "--out", png, "--gain", "0.12"])
            line = next((x for x in rr.stdout.splitlines() if "可见" in x), "")
            if not png.exists():
                print(f"t={t} 渲染失败", (rr.stderr or "")[-200:])
                continue
            a = np.asarray(Image.open(png).convert("RGB"), dtype=np.float32)
            imgs.append(a)
            print(f"t={t} {line.strip()} 亮度={a.mean():.2f} 亮像素={(a.max(2)>20).sum()}")
        if len(imgs) >= 2:
            d = np.abs(imgs[0] - imgs[-1])
            print(f"帧间差 t0.1 vs t0.9: mean={d.mean():.3f} 变化像素={(d.max(2)>8).sum()}")


if __name__ == "__main__":
    main()
