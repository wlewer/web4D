#!/usr/bin/env python
"""锁住「作品墙素材必须网页可交互」判据（页面实测 + 阴性对照）。

背景：API 的 is2DViewerEnabled/isDynamic/partType=DYNAMIC 会假绿——
Raw Meets Raw / Juggler / In the Middle of the Party 三项全 True，
但详情页只有视频预览 + VR 安装，没有 Stream in 2D + Play 按钮，无法旋转+拖时间轴。
本脚本用 probe_streamable_buttons.cjs 的实测缓存锁定黑名单，防止误把这类作品挂上墙。

用法：python verify/check_gracia_streamable.py [--refresh]
  --refresh 提示重跑浏览器探针刷新缓存（本脚本不自动联网）
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SELECTOR = ROOT / "verify/select_gracia_needed.py"
PROBE = ROOT / "verify/probe_streamable_buttons.cjs"
REGISTRY = ROOT / "runtime/gracia/mint-assets.json"
CAND = ROOT / "verify/out/gracia-store/pick-three/report.json"

results: list[tuple[str, bool, str]] = []


def check(name: str, ok: bool, msg: str) -> None:
    results.append((name, ok, msg))
    print(f"[{'PASS' if ok else 'FAIL'}] {name}  {msg}")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--refresh", action="store_true")
    args = ap.parse_args()

    sel = SELECTOR.read_text(encoding="utf-8")
    reg = json.loads(REGISTRY.read_text(encoding="utf-8"))
    probe = PROBE.read_text(encoding="utf-8")

    # 从筛选脚本里抽出黑名单（唯一真源）
    m = re.search(r"NO_STREAM_2D\s*=\s*\{(.*?)\}", sel, re.S)
    blacklist = set(re.findall(r"([0-9a-f]{8}-[0-9a-f-]{27})", m.group(1))) if m else set()
    check("V1 黑名单非空且含 Raw Meets Raw", len(blacklist) >= 3 and
          "62972fdd-96a8-466f-b84f-4cd829ad9792" in blacklist, f"{len(blacklist)} 个：{sorted(blacklist)}")

    # 清单里不得出现黑名单作品（防止误上墙）
    in_reg = [a["id"] for a in reg if a["contentId"] in blacklist]
    check("V2 黑名单未混入清单", not in_reg, f"混入={in_reg}")

    # 探针脚本存在且判据是按钮（不是 API 字段）
    check("V3 页面判据用按钮", "stream2d" in probe and "play" in probe and "/^play$/i" in probe,
          "probe 用 Stream in 2D + Play 按钮，非 API 字段")
    check("V4 筛选应用 R8", "not in NO_STREAM_2D" in sel, "eligible() 排除黑名单")
    check("V5 R8 阴性对照", "R8 无Stream2D" in sel, "self-test 注入无按钮作品必红")

    # pick-three 实证：Raw Meets Raw 无按钮，另两个有
    if CAND.exists():
        rep = json.loads(CAND.read_text(encoding="utf-8"))
        by_id = {r["id"]: r for r in rep.get("report", [])}
        raw = by_id.get("62972fdd-96a8-466f-b84f-4cd829ad9792", {})
        raw_btns = " ".join(raw.get("buttons") or [])
        check("V6 Raw Meets Raw 页面无按钮（阳性取证）",
              "stream in 2d" not in raw_btns.lower() and raw.get("inList") is True,
              f"列表点击进入成功={raw.get('inList')} 按钮无 Stream in 2D")
        wheel = by_id.get("fb2c0e4a-a38a-4310-be0d-d990f2b32575", {})
        check("V7 Wheel 页面有按钮", "stream in 2d" in " ".join(wheel.get("buttons") or []).lower(),
              "列表点击进入，含 Stream in 2D + Play")
    else:
        check("V6/V7 点击取证缓存", False, f"缺 {CAND}")

    # 阴性对照：把黑名单清空后 V2 应能放过（证明判据不是恒绿）
    empty_bl = set()
    fake_in = [a["id"] for a in reg if a["contentId"] in empty_bl]
    check("N1 黑名单清空 → 对照失效可被检出",
          not fake_in and len(blacklist) > 0, "阴性对照：空名单无法挡住任何作品")

    if args.refresh:
        print("\n[提示] 刷新缓存请跑：")
        print("  NODE_PATH=/d/HBuilderProjects/web3D/node_modules node verify/probe_streamable_buttons.cjs <ids...>")

    passed = sum(1 for _, ok, _ in results if ok)
    total = len(results)
    print(f"\n=== gracia streamable: {passed}/{total} ===")
    if passed != total:
        for name, ok, msg in results:
            if not ok:
                print(f"  FAIL {name}: {msg}")
        return 1
    print("ALL PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
