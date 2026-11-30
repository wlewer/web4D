#!/usr/bin/env python
"""从 Gracia 商店 41 件里筛「真正需要本地化」的整包作品（KO 基准，可复现 + 阴性对照）。

判据来源：用户定调「从 KO 比对，只下载咱们需要的」。KO 是已实证能播能控的样本：
  V6 族(mintVersion=6) + DYNAMIC + 2D 可看 + 体积 256 MB。
所以「需要的」= 同一播放链路（V6 整包 mint，能旋转+拖时间轴）+ 体积不比 KO 量级夸张。

筛选规则（全部必须满足）：
  R1 mintVersion == 6                   同族，复用已验证的 fetch→File→sceneOpenLocal 链路
  R2 partType == DYNAMIC 且 isDynamic   真 4D 序列（排除唯一 STATIC 的 PCB 焊接）
  R3 is2DViewerEnabled == True          官网能旋转控制（用户要的「能控制4D立体效果」）
  R4 priceCategory == FREE              合规：只取免费
  R5 dl_status==200 且 range_status==206 实测可下可续传
  R6 totalBytes <= 512 MiB              体积小样本（KO 256MB 的 2 倍封顶；挡掉 GB 级）
  R7 不在已登记清单（mint-assets.json）  排除已下/已登记的 4 个
  R8 页面实测有 Stream in 2D + Play      见 verify/probe_streamable_buttons.cjs：
     API 的 is2DViewerEnabled/isDynamic 会假绿——Raw Meets Raw/Juggler/In the Middle
     三项全 True 却只有视频预览+VR 下载，无网页可交互入口。作品墙必须要能旋转+拖时间轴。

用法：python verify/select_gracia_needed.py [--json] [--self-test]
  --json      输出机器可读清单（供下载脚本消费）
  --self-test 跑阴性对照：注入违反 R1..R7 的伪条目，判据必须全部拒绝
"""
from __future__ import annotations

import argparse
import copy
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
INVENTORY = ROOT / "verify/out/gracia-store/inventory-v2.json"
REGISTRY = ROOT / "runtime/gracia/mint-assets.json"
CAP_MB = 512

# R8 页面实测（probe_streamable_buttons.cjs，2026-11-30）：详情页无 Stream in 2D + Play。
# 缓存成静态名单，让离线筛选脚本也能应用页面判据；名单变更须重跑浏览器探针并更新此处。
NO_STREAM_2D = {
    "62972fdd-96a8-466f-b84f-4cd829ad9792",  # Raw Meets Raw — 只有 0:07 视频预览 + VR 3.47GB
    "7baf321d-7f69-4a29-b9e7-a981f1bd5a19",  # Juggler 17-iPhone — 无 Stream in 2D
    "a0693a55-d42e-4097-92a5-02a0127fa65b",  # In the Middle of the Party — 无 Stream in 2D
}


def registered_ids() -> set[str]:
    try:
        return {a["contentId"] for a in json.loads(REGISTRY.read_text(encoding="utf-8"))}
    except Exception:
        return set()


def eligible(x: dict, reg: set[str]) -> bool:
    return (
        x.get("mintVersion") == 6
        and x.get("partType") == "DYNAMIC"
        and bool(x.get("isDynamic"))
        and bool(x.get("is2DViewerEnabled"))
        and x.get("priceCategory") == "FREE"
        and x.get("dl_status") == 200
        and x.get("range_status") == 206
        and (x.get("totalBytes") or 0) <= CAP_MB * 1024 * 1024
        and x.get("id") not in reg
        and x.get("id") not in NO_STREAM_2D
    )


def select() -> list[dict]:
    inv = json.loads(INVENTORY.read_text(encoding="utf-8"))
    reg = registered_ids()
    out = [x for x in inv if eligible(x, reg)]
    out.sort(key=lambda x: x.get("totalBytes") or 0)
    return out


def self_test() -> int:
    """阴性对照：每条规则各注入一个反例，eligible 必须为 False；真 KO 必须为 True。"""
    inv = json.loads(INVENTORY.read_text(encoding="utf-8"))
    base = next(x for x in inv if x["title"] == "KO")
    reg: set[str] = set()
    fails: list[str] = []

    mutations = {
        "R1 V5族": {"mintVersion": 5},
        "R2 STATIC": {"partType": "STATIC", "isDynamic": False},
        "R3 2D不可看": {"is2DViewerEnabled": False},
        "R4 非FREE": {"priceCategory": "PAID"},
        "R5 无直链": {"dl_status": 403},
        "R5 无Range": {"range_status": 416},
        "R6 超大(1GB)": {"totalBytes": 1024 * 1024 * 1024},
        "R7 已登记": {"id": base["id"]},
        # 用体积合规(333MB)的 Juggler 注入，避免被 R6 体积门槛抢先挡掉导致假绿
        "R8 无Stream2D": {"id": "7baf321d-7f69-4a29-b9e7-a981f1bd5a19"},
    }
    if not eligible(base, reg):
        fails.append("阳性对照失败：真 KO 应通过")
    reg_all = {base["id"]}
    if eligible(base, reg_all):
        fails.append("阴性对照失败：已登记 KO 应被排除")
    for label, mut in mutations.items():
        fake = copy.deepcopy(base)
        fake.update(mut)
        if "id" not in mut:
            fake["id"] = "fake-" + label  # 避开 R7 干扰
        # R7 必须放进「包含该 id」的注册表才构成有效注入；其余规则用空注册表隔离。
        use_reg = reg_all if label == "R7 已登记" else reg
        if eligible(fake, use_reg):
            fails.append(f"阴性对照失败：{label} 应被拒绝却通过")

    for f in fails:
        print(f"[FAIL] {f}")
    print(f"\nself-test: {len(mutations) + 2 - len(fails)}/{len(mutations) + 2} "
          f"({'ALL PASS' if not fails else 'HAS FAILURE'})")
    return 0 if not fails else 1


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()
    if args.self_test:
        return self_test()
    out = select()
    if args.json:
        print(json.dumps(out, ensure_ascii=False))
    else:
        print(f"按 KO 基准筛出 {len(out)} 件（V6 + DYNAMIC + 2D + FREE + ≤{CAP_MB}MB + 未登记）：")
        for x in out:
            print(f"  {x['totalBytes']/1e6:7.1f} MB  {x['title'][:36]:36}  {x['id']}")
        print(f"  合计 {sum(x['totalBytes'] for x in out)/1e6:.1f} MB")
    return 0


if __name__ == "__main__":
    sys.exit(main())
