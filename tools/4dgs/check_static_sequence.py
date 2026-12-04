#!/usr/bin/env python
"""逐帧静态 3DGS 4D 序列自检（Mode C）。

用法：
  python tools/4dgs/check_static_sequence.py <动作文件夹>

检查：time_00000.ply / 00000.ply 连续、>=2 帧、每帧标准 3DGS 字段、SH 列数合法、
单帧/总量限制、delivery.json（mode=static-3dgs-sequence、frames、frame_times、
points/sh_degree 数组与 PLY 一致）。不要求各帧 N 相同，也不要求点序/fixed_identity。
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

REQUIRED = {
    "x", "y", "z", "opacity",
    "scale_0", "scale_1", "scale_2",
    "rot_0", "rot_1", "rot_2", "rot_3",
    "f_dc_0", "f_dc_1", "f_dc_2",
}
SH_REST_OK = {0, 9, 24, 45}
MAX_FILE = 1024 ** 3
MAX_TOTAL = 4 * 1024 ** 3


def header(path: Path) -> dict:
    raw = path.open("rb").read(65536)
    if not raw.startswith(b"ply"):
        raise ValueError("不是 PLY 文件")
    head = raw.decode("ascii", "ignore").split("end_header", 1)[0]
    if re.search(r"element\s+chunk\s+\d+", head) or "min_motion" in head:
        raise ValueError("检测到 4DV 私有 .c.ply（不是静态 3DGS PLY）")
    m = re.search(r"element\s+vertex\s+(\d+)", head)
    if not m:
        raise ValueError("缺少 element vertex")
    props = set(re.findall(r"^property\s+\w+\s+(\w+)", head, re.M))
    rest = len([p for p in props if p.startswith("f_rest_")])
    return {"n": int(m.group(1)), "props": props, "sh_rest": rest,
            "binary": "format binary_little_endian" in head}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("folder", type=Path)
    ap.add_argument("--skip-json", action="store_true",
                    help="不要求 delivery.json；我们自己的内部预检可用")
    a = ap.parse_args()
    root = a.folder
    fails: list[str] = []
    warns: list[str] = []
    files = sorted(root.glob("*.ply"))
    if len(files) < 2:
        fails.append(f"帧数 {len(files)} < 2")
    names = [p.name for p in files]
    for name in names:
        if not re.fullmatch(r"(?:time_)?\d{5}\.ply", name):
            fails.append(f"命名不合规: {name}（要求 time_00000.ply 或 00000.ply）")
            break
    nums = [int(re.search(r"(\d+)", p.stem).group(1)) for p in files if re.search(r"(\d+)", p.stem)]
    if nums and nums[0] != 0:
        fails.append(f"首帧必须从 0 开始（当前 {nums[0]}）")
    if nums and nums != list(range(nums[0], nums[0] + len(nums))):
        fails.append("帧号不连续或重复")

    sizes = [p.stat().st_size for p in files]
    if any(x > MAX_FILE for x in sizes):
        fails.append("存在单文件 >1GB")
    if sum(sizes) > MAX_TOTAL:
        fails.append(f"PLY 总量 {sum(sizes) / 1024**3:.2f}GB >4GB")

    ns: list[int] = []
    shs: list[int] = []
    for p in files:
        try:
            h = header(p)
        except Exception as e:  # noqa: BLE001
            fails.append(f"{p.name}: {e}")
            continue
        missing = REQUIRED - h["props"]
        if missing:
            fails.append(f"{p.name}: 缺少字段 {sorted(missing)}")
        if h["sh_rest"] not in SH_REST_OK:
            fails.append(f"{p.name}: f_rest 列数 {h['sh_rest']} 不合法")
        if not h["binary"]:
            warns.append(f"{p.name}: 不是 binary_little_endian（可读但更慢）")
        ns.append(h["n"])
        shs.append(h["sh_rest"])

    delivery = root / "delivery.json"
    if a.skip_json:
        warns.append("未要求 delivery.json（内部预检模式；上传时由 web4D 生成清单）")
    elif not delivery.is_file():
        fails.append("缺少 delivery.json")
    else:
        try:
            d = json.loads(delivery.read_text(encoding="utf-8"))
            if d.get("schema") != "web4d-static-3dgs-sequence/v1":
                fails.append("delivery.json schema 必须为 web4d-static-3dgs-sequence/v1")
            if d.get("mode") != "static-3dgs-sequence":
                fails.append("delivery.json mode 必须为 static-3dgs-sequence")
            if int(d.get("frames") or 0) != len(files):
                fails.append(f"delivery.json frames={d.get('frames')} != 实际 {len(files)}")
            ff = d.get("frame_files") or []
            if list(ff) != names:
                fails.append("frame_files 与实际文件名/顺序不一致")
            times = d.get("frame_times") or []
            if len(times) != len(files):
                fails.append(f"frame_times 数量 {len(times)} != 帧数 {len(files)}")
            else:
                try:
                    tv = [float(x) for x in times]
                    if any(tv[i + 1] < tv[i] for i in range(len(tv) - 1)):
                        fails.append("frame_times 不是递增")
                except Exception:
                    fails.append("frame_times 含非数字")
            pts = d.get("points") or []
            if len(pts) != len(files):
                fails.append("points 数组数量与帧数不一致")
            else:
                bad = [i for i, (v, n) in enumerate(zip(pts, ns)) if int(v) != n]
                if bad:
                    fails.append(f"points 与 PLY N 不一致，帧索引 {bad[:5]}")
            deg = d.get("sh_degree") or []
            deg_by_rest = {0: 0, 9: 1, 24: 2, 45: 3}
            if len(deg) != len(files):
                fails.append("sh_degree 数组数量与帧数不一致")
            else:
                bad = [i for i, (v, s) in enumerate(zip(deg, shs)) if int(v) != deg_by_rest.get(s, -1)]
                if bad:
                    fails.append(f"sh_degree 与 PLY f_rest 不一致，帧索引 {bad[:5]}")
            for k in ("camera", "coordinate_system", "background", "mask_policy"):
                if not d.get(k):
                    warns.append(f"delivery.json 未声明 {k}（无法自动验证一致性）")
            if d.get("fixed_identity"):
                warns.append("检测到 fixed_identity=true；本模式不要求，也不据此验收")
        except Exception as e:  # noqa: BLE001
            fails.append(f"delivery.json 解析失败: {e}")

    print(f"folder: {root}")
    print(f"frames: {len(files)}  N(min/max): {(min(ns), max(ns)) if ns else '?'}  sh_rest: {sorted(set(shs))}  total: {sum(sizes) / 1024**3:.2f}GB")
    for w in warns:
        print("WARN", w)
    for f in fails:
        print("FAIL", f)
    print("PASS" if not fails else "FAILED")
    print("NOTE: 点数/点序可不同；相机/世界坐标/背景一致性、NaN 仍需训练方声明与抽查。")
    return 0 if not fails else 1


if __name__ == "__main__":
    sys.exit(main())
