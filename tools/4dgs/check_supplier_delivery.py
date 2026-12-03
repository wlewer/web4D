#!/usr/bin/env python
"""供应商交付前自检：只读 PLY 头，不加载整帧数据。

用法：
  python tools/4dgs/check_supplier_delivery.py <动作文件夹>
  python tools/4dgs/check_supplier_delivery.py <动作文件夹> --skip-json

检查：命名 time_00000.ply 连续、>=12 帧、每帧 element vertex N 一致、
标准 3DGS 必需字段、SH 列数一致、单帧 <=1GB、总量 <=4GB、delivery.json。
不检查：点序、世界坐标一致性、NaN/Inf（这些仍需训练方保证/人工抽查）。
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
        raise ValueError("检测到 4DV 私有 .c.ply（不是标准逐帧 3DGS）")
    m = re.search(r"element\s+vertex\s+(\d+)", head)
    if not m:
        raise ValueError("缺少 element vertex")
    props = set(re.findall(r"^property\s+\w+\s+(\w+)", head, re.M))
    rest = len([p for p in props if p.startswith("f_rest_")])
    return {
        "n": int(m.group(1)),
        "props": props,
        "sh_rest": rest,
        "binary": "format binary_little_endian" in head,
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("folder", type=Path)
    ap.add_argument("--skip-json", action="store_true")
    a = ap.parse_args()
    folder = a.folder
    fails: list[str] = []
    warns: list[str] = []
    files = sorted(folder.glob("*.ply"), key=lambda p: p.name)
    if len(files) < 12:
        fails.append(f"帧数 {len(files)} < 12")
    names = [p.name for p in files]
    for name in names:
        if not re.fullmatch(r"time_\d{5}\.ply", name):
            fails.append(f"命名不合规: {name}（要求 time_00000.ply）")
            break
    nums = []
    for p in files:
        m = re.search(r"(\d+)", p.stem)
        if m:
            nums.append(int(m.group(1)))
    if nums and nums[0] != 0:
        fails.append(f"帧号必须从 0 开始（当前首帧 {nums[0]}）")
    if nums and nums != list(range(nums[0], nums[0] + len(nums))):
        fails.append("帧号不连续或重复")

    sizes = [p.stat().st_size for p in files]
    if any(x > MAX_FILE for x in sizes):
        fails.append("存在单文件 >1GB")
    if sum(sizes) > MAX_TOTAL:
        fails.append(f"PLY 总量 {sum(sizes) / 1024**3:.2f}GB >4GB")

    counts: list[int] = []
    prop_sets: list[frozenset[str]] = []
    sh_counts: list[int] = []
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
        counts.append(h["n"])
        prop_sets.append(frozenset(h["props"]))
        sh_counts.append(h["sh_rest"])

    if counts:
        if len(set(counts)) != 1:
            fails.append(f"点数不一致: {sorted(set(counts))[:6]}")
        if len(set(prop_sets)) != 1:
            fails.append("各帧属性集合不一致")
        if len(set(sh_counts)) != 1:
            fails.append(f"SH 列数不一致: {sorted(set(sh_counts))}")

    delivery = folder / "delivery.json"
    if not a.skip_json:
        if not delivery.is_file():
            fails.append("缺少 delivery.json")
        else:
            try:
                d = json.loads(delivery.read_text(encoding="utf-8"))
                for k in ("fps", "frames", "duration", "points", "sh_degree", "fixed_identity"):
                    if k not in d:
                        fails.append(f"delivery.json 缺字段 {k}")
                if d.get("fixed_identity") is not True:
                    fails.append("delivery.json fixed_identity 必须为 true")
                deg_by_rest = {0: 0, 9: 1, 24: 2, 45: 3}
                if sh_counts and int(d.get("sh_degree", -1)) != deg_by_rest[sh_counts[0]]:
                    fails.append(f"delivery.json sh_degree={d.get('sh_degree')} 与 f_rest={sh_counts[0]} 不符")
                if counts and int(d.get("points") or 0) != counts[0]:
                    fails.append(f"delivery.json points={d.get('points')} != PLY N={counts[0]}")
                if int(d.get("frames") or 0) != len(files):
                    fails.append(f"delivery.json frames={d.get('frames')} != 实际 {len(files)}")
                fps = float(d.get("fps") or 0)
                dur = float(d.get("duration") or 0)
                if fps > 0 and dur > 0 and len(files) > 1:
                    expect = (len(files) - 1) / fps
                    if abs(expect - dur) > 0.02:
                        fails.append(f"delivery.json duration={dur} != (N-1)/fps={expect:.3f}")
            except Exception as e:  # noqa: BLE001
                fails.append(f"delivery.json 解析失败: {e}")

    print(f"folder: {folder}")
    print(f"frames: {len(files)}  N: {counts[0] if counts else '?'}  sh_rest: {sh_counts[0] if sh_counts else '?'}  total: {sum(sizes) / 1024**3:.2f}GB")
    for w in warns:
        print("WARN", w)
    for f in fails:
        print("FAIL", f)
    print("PASS" if not fails else "FAILED")
    print("NOTE: 点序/世界坐标一致性/NaN 不能由本脚本证明，仍需训练方声明与抽查。")
    return 0 if not fails else 1


if __name__ == "__main__":
    sys.exit(main())
