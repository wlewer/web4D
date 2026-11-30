#!/usr/bin/env python
"""真实 4DGS 资产库统一布局静态验收 + 阴性对照。

锁住：
  1. 卡片墙 / 技术清单双视图共存，默认卡片墙，同一份 catalog
  2. 单行工具栏（标题 + 统计 + 筛选 + 搜索 + 字段说明 + 视图切换）
  3. 卡片底部只留操作按钮，源数据/球谐并入海报信息行
  4. 4DV 转码台账通过 dv-<slug> 对齐 catalog，下载/转码/官方入口不丢
  5. 技术字段说明常驻，字段含义可查

用法：python verify/check_asset_library_layout.py
"""
from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LIB = ROOT / "frontend/src/pages/Real4DGS.tsx"
PROBE = ROOT / "verify/probe_asset_library_layout.cjs"

results: list[tuple[str, bool, str]] = []


def check(cid: str, ok: bool, msg: str) -> None:
    results.append((cid, ok, msg))
    print(f"[{'PASS' if ok else 'FAIL'}] {cid}  {msg}")


def main() -> int:
    s = LIB.read_text(encoding="utf-8")
    p = PROBE.read_text(encoding="utf-8")

    check("L1 双视图状态", 'const [view, setView] = useState<"cards" | "table">("cards")' in s,
          "默认卡片墙，可切技术清单")
    check("L2 视图切换按钮", 'aria-pressed={view === "cards"}' in s and 'aria-pressed={view === "table"}' in s
          and "卡片墙" in s and "技术清单" in s, "两个按钮互斥并带选中态")
    check("L3 单份目录渲染两视图", 'view === "cards" ? (' in s and "filtered.map((r)" in s
          and s.count("filtered.map((r)") == 2, "同一份 filtered 数据分别喂卡片和表格")
    check("L4 单行工具栏", 'flex flex-wrap items-center gap-2 border-b border-white/5 px-3 py-2' in s
          and "border-b border-white/5 px-4 py-2" not in s, "筛选/搜索并入标题行，不再占第二行")
    check("L5 卡片紧凑操作区", 'flex justify-end p-2 pt-0' in s
          and "flex flex-wrap items-center gap-1.5 p-2.5" not in s, "卡片底部只留一行按钮，源数据移入海报信息")
    check("L6 海报信息含源数据", "[r.points, r.durationLabel, r.shLabel, r.sourceLabel]" in s,
          "点数/时长/球谐/源数据合并到海报底部，避免多占一行")
    check("L7 字段说明常驻", "技术字段干嘛用？" in s and "deg2=8 系数、deg3=15 系数" in s,
          "技术列含义可随时展开查")
    check("L8 4DV 台账对齐 catalog", "caseMap.get(x.id)" in s and "syntheticFromCase(c)" in s,
          "按 dv-<slug> 关联，未转码案例补只读行")
    check("L9 转码入口保留", 'startJob("build", r.caseInfo as RealCase)' in s
          and 'startJob("fetch", r.caseInfo as RealCase)' in s, "下载/转码按钮随行保留")
    check("L10 播放元信息不丢", "playUrlWithMeta(x.url, caseInfo?.meta)" in s,
          "统一后播放链接仍带点数与 SH 来源")
    check("L11 运行时探针覆盖", "'默认只有卡片墙无表格'" in p and "'切清单后只有表格无卡片'" in p
          and "'切回卡片墙恢复'" in p, "双视图 + 筛选 + 搜索 + 还原闭环")

    # 阴性对照：任一关键结构退回旧写法必须红
    n1 = s.replace('view === "cards" ? (', 'true ? (')
    check("N1 去掉双视图分支 → 必红", n1 != s and 'view === "cards" ? (' not in n1,
          "阴性对照：两视图无法切换可被检出")
    n2 = s.replace('aria-pressed={view === "cards"}', "").replace('aria-pressed={view === "table"}', "")
    check("N2 去掉选中态 → 必红", n2 != s and "aria-pressed={view ===" not in n2,
          "阴性对照：按钮无互斥反馈可被检出")
    n3 = s.replace("技术字段干嘛用？", "说明")
    check("N3 去掉字段说明 → 必红", n3 != s and "技术字段干嘛用？" not in n3,
          "阴性对照：字段含义丢失可被检出")
    n4 = s.replace("caseMap.get(x.id)", "null")
    check("N4 去掉台账对齐 → 必红", n4 != s and "caseMap.get(x.id)" not in n4,
          "阴性对照：4DV 转码字段丢失可被检出")
    n5 = s.replace('flex justify-end p-2 pt-0', 'flex flex-wrap items-center gap-1.5 p-2.5')
    check("N5 恢复旧两行页脚 → 必红", n5 != s and 'flex justify-end p-2 pt-0' not in n5,
          "阴性对照：卡片重新变高可被检出")
    compact = 'flex flex-wrap items-center gap-2 border-b border-white/5 px-3 py-2'
    n6 = s.replace(compact, 'flex flex-wrap items-center gap-2 border-b border-white/5 px-4 py-2')
    check("N6 拆成两行工具栏 → 必红", n6 != s and compact not in n6,
          "阴性对照：顶部重新浪费空间可被检出")

    passed = sum(1 for _, ok, _ in results if ok)
    total = len(results)
    print(f"\n=== asset library layout: {passed}/{total} ===")
    if passed != total:
        for cid, ok, msg in results:
            if not ok:
                print(f"  FAIL {cid}: {msg}")
        return 1
    print("ALL PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
