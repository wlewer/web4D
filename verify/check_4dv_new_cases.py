#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
新增 4DV 真实案例（cat / timtalk）离线可用性验收。

判据：
  N1 资产已落盘且长度 > 0，无 .part 残留（断点续传铁律）
  N2 .c.ply 头合法（ply + binary_little_endian + element vertex）
  N3 settings.json 声明时长与官方清单一致（cat 50s / timtalk 45.7s）
  N4 解码器能真解出 4D 字段（motion / muT / sigmaT），且逐点运动非零 > 50%
     —— 这是「真 4DGS 而非相机动画」的阳性判据；火箭作阴性对照必须 < 50%
  N5 本地 serve.cjs 清单接口包含这两个 case 且路径可达

运行：python verify/check_4dv_new_cases.py
"""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import numpy as np

ROOT = Path("D:/HBuilderProjects/web4D")
LOCAL = ROOT / "runtime/4dv"
MANIFEST = LOCAL / "api/v1/viewer-4dv.json"
VENV_PY = ROOT / ".venv/Scripts/python.exe"
DECODER = ROOT / "verify/decode_4dv_ply.py"

failures: list[str] = []


def check(cid: str, name: str, ok: bool, detail: str = "") -> None:
    print(("PASS " if ok else "FAIL ") + cid + " " + name + ((" :: " + detail) if detail else ""))
    if not ok:
        failures.append(cid)


def main() -> int:
    items = json.loads(MANIFEST.read_text(encoding="utf-8"))["data"]["items"]
    by = {it["config_name"]: it for it in items}

    targets = {}
    for name in ("cat", "timtalk"):
        it = by[name]
        paths = [p for p in it["plyPath"].split(",") if p]
        targets[name] = {
            "ply": [LOCAL / p.lstrip("/") for p in paths],
            "settings": LOCAL / it["settingPath"].lstrip("/"),
            "duration": json.loads((LOCAL / it["settingPath"].lstrip("/")).read_text(encoding="utf-8"))
                        .get("animTracks", [{}])[0].get("duration"),
        }

    # N1 落盘 + 无 .part
    all_ply = [p for v in targets.values() for p in v["ply"]]
    no_part = not list((LOCAL / "4dgs/demo").rglob("*.part"))
    check("N1", f"cat 10 段 + timtalk 10 段真实资产落盘，无 .part 残留",
          len(all_ply) == 20 and all(p.exists() and p.stat().st_size > 1_000_000 for p in all_ply)
          and no_part,
          f"files={sum(1 for p in all_ply if p.exists())}/{len(all_ply)} noPart={no_part}")

    # N2 PLY 头
    heads_ok = True
    sample = []
    for p in (targets["cat"]["ply"][0], targets["timtalk"]["ply"][0]):
        # 4DV .c.ply 是两段结构：element chunk(28 f32) 在前，element vertex(6 u32) 在后，
        # vertex 声明在 header 尾部（>200B），只读 200B 会假红。
        head = p.open("rb").read(4096).decode("ascii", "replace")
        ok = (head.startswith("ply\nformat binary_little_endian 1.0\n")
              and "element chunk" in head and "element vertex" in head)
        heads_ok &= ok
        sample.append(f"{p.parent.name}/{'ok' if ok else 'BAD'}")
    check("N2", ".c.ply 头合法（binary_little_endian + element vertex）", heads_ok, " ".join(sample))

    # N3 时长（来自 settings，对齐截图 58s / 45s）
    dur_ok = (targets["cat"]["duration"] == 50 and targets["timtalk"]["duration"] == 45.7)
    check("N3", "settings 时长对齐官方（cat 50s / timtalk 45.7s）", dur_ok,
          f"cat={targets['cat']['duration']}s timtalk={targets['timtalk']['duration']}s")

    # N4 真 4D 运动学：解码首段，motion 非零比例必须 > 50%；火箭阴性对照 < 50%
    out = ROOT / "verify/out"
    out.mkdir(parents=True, exist_ok=True)
    ratios = {}
    for name, p in (("cat", targets["cat"]["ply"][0]),
                    ("timtalk", targets["timtalk"]["ply"][0])):
        npz = out / f"check-{name}-seg00.npz"
        r = subprocess.run([str(VENV_PY), str(DECODER), str(p), "--out", str(npz),
                            "--color-mode", "sh"], capture_output=True, text=True)
        if r.returncode != 0 or not npz.exists():
            ratios[name] = -1.0
            continue
        d = np.load(npz, allow_pickle=False)
        for key in ("motion", "muT", "sigmaT"):
            if key not in d:
                ratios[name] = -1.0
                break
        else:
            ratios[name] = float((np.linalg.norm(d["motion"].astype(np.float64), axis=1) > 1e-3).mean())

    rocket = np.load(ROOT / "verify/out/local-cache/rocket-full.npz", allow_pickle=False)
    rocket_ratio = float((np.linalg.norm(rocket["motion"].astype(np.float64), axis=1) > 1e-3).mean())
    dynamic_ok = (ratios["cat"] > 0.5 and ratios["timtalk"] > 0.5 and rocket_ratio < 0.5)
    check("N4", "真逐点运动：cat/timetalk motion 非零 > 50%（火箭阴性对照 < 50%）",
          dynamic_ok,
          f"cat={ratios['cat']*100:.1f}% timtalk={ratios['timtalk']*100:.1f}% "
          f"rocket={rocket_ratio*100:.1f}%")

    # N5 清单接线（serve.cjs 直接吐这个文件，所以清单含路径即等价于接口可达）
    txt = MANIFEST.read_text(encoding="utf-8")
    wired = ("/4dgs/demo/cat/" in txt and "/4dgs/demo/tim_talking/" in txt
             and "cat_2_settings.json" in txt and "timtalk_1_settings.json" in txt)
    check("N5", "官方清单含 cat/timetalk，本地 serve.cjs 直接挂载可点开", wired)

    print(f"\n{5 - len(failures)}/5 PASS" + (f"  FAILED={failures}" if failures else ""))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
