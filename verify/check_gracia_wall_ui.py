#!/usr/bin/env python
"""作品墙 Gracia 面板 UI 验收（静态判据 + 阴性对照）。

锁住：
  1. 播放器按钮中文化、天空映射作用域正确（曾因局部作用域 ReferenceError 导致画布空）
  2. 音频按本地真实文件判定（曾因信 withAudio 元数据而假绿）
  3. 作品墙浮动面板在右侧、不占布局、标题叠海报、滚动条隐藏、无冗余信息卡
  4. 左下署名/右下重置按钮已删且事件绑定同步删除

用法：python verify/check_gracia_wall_ui.py
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PLAYER = ROOT / "runtime/gracia/index.html"
WALL = ROOT / "frontend/src/pages/Wall.tsx"
CSS = ROOT / "frontend/src/index.css"
CATALOG = ROOT / "backend/app/api/v1/asset_catalog.py"

results: list[tuple[str, bool, str]] = []


def check(cid: str, ok: bool, msg: str) -> None:
    results.append((cid, ok, msg))
    print(f"[{'PASS' if ok else 'FAIL'}] {cid}  {msg}")


def main() -> int:
    p = PLAYER.read_text(encoding="utf-8")
    w = WALL.read_text(encoding="utf-8")
    c = CSS.read_text(encoding="utf-8")
    cat = CATALOG.read_text(encoding="utf-8")

    # --- 播放器中文 ---
    zh = ["场景</span>", "环境光</span>", "打开文件", "场景源", "重置" ]
    # 重置按钮已删，用 "无" 天空标签代替检查
    zh = ["场景</span>", "环境光</span>", "打开文件", "场景源", "天空"]
    missing = [k for k in zh if k not in p]
    check("U1 播放器按钮中文化", not missing, "全部命中" if not missing else f"缺失 {missing}")

    # --- 天空 label 作用域（关键：曾导致画布空） ---
    def_sky = p.find("const skyLabel = (name)")
    def_init = p.find("function initSkyDropdown()")
    use = p.find("skyLabel(defaultSky)")
    check("U2 skyLabel 在 initSkyDropdown 外定义", def_sky >= 0 and def_init >= 0 and def_sky < def_init,
          f"定义@{def_sky} < init@{def_init}")
    check("U3 初始化调用可访问 skyLabel", use >= 0 and def_sky < use,
          f"使用@{use} 在定义之后")
    # 阴性对照：把定义挪进函数体内（模拟 bug）必须判定失败
    fake = p.replace("const skyLabel = (name) => SKY_LABELS[name] || name;\n\n    function initSkyDropdown()",
                     "function initSkyDropdown() {\n        const skyLabel = (name) => SKY_LABELS[name] || name;")
    n2 = fake.find("const skyLabel = (name)")
    n3 = fake.find("function initSkyDropdown()")
    check("N1 把 skyLabel 挪进函数 → 必红", not (n2 >= 0 and n3 >= 0 and n2 < n3),
          "阴性对照：作用域错误可被检出")

    # --- 滑动条主题色 ---
    check("U4 滑动条主题色", "#3b82f6" in p and ".vb-fill" in p, "vb-fill 使用 #3b82f6")

    # --- 删除的两处 UI ---
    check("U5 左下署名已删", "class=\"ph-credit\"" not in p, "无 ph-credit 元素")
    check("U6 右下重置按钮已删", "id=\"resetCam\"" not in p and "$('resetCam').onclick" not in p,
          "元素与事件绑定均已删除")

    # --- 音频按真实文件判定 ---
    check("U7 catalog 按本地 wav 判定", "wav.exists() and wav.stat().st_size > 0" in cat,
          "不再信 metadata.withAudio")
    check("U8 has_audio 字段输出", '"has_audio": has_audio' in cat, "catalog 输出 has_audio")

    # --- 作品墙浮动面板 ---
    check("U9 面板在右侧", "right-3" in w and "top-16" in w, "absolute right-3 top-16")
    check("U10 面板不占布局", "absolute bottom-14 right-3" in w and 'className="absolute inset-0 bg-black"' in w,
          "iframe 容器 absolute inset-0 + 面板 absolute right-3")
    check("U11 标题叠海报", "absolute inset-x-0 bottom-0 truncate bg-gradient-to-t" in w,
          "标题覆盖在缩略图底部")
    check("U12 滚动条隐藏", "scrollbar-hide" in w and ".scrollbar-hide::-webkit-scrollbar" in c,
          "面板与全局工具类双写")
    check("U13 冗余信息卡已删", "bottom-14 right-4 max-w-xs" not in w,
          "详情文字卡不再重复")

    # --- 本轮：header 浮动 + 网格卡片文字叠海报 ---
    check("U14 header 居中浮在画布上", 'pointer-events-none absolute left-1/2 top-0 z-20 flex -translate-x-1/2' in w,
          "header absolute 居中，避开左上工具栏与右侧面板")
    check("U15 header 只留名称+4DGS", '<Chip tone={activeCard.kind === "stream" ? "amber" : "green"}>4DGS</Chip>' in w
          and "{activeIndex + 1}/{filtered.length}" not in w,
          "去掉翻页计数与多 chip，仅保留 4DGS 标识")
    check("U16 画布容器铺满", "absolute inset-0 bg-black" in w and "flex min-h-0 flex-1" not in w,
          "iframe 容器 absolute inset-0")
    check("U17 网格标题叠海报", "absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/95" in w,
          "卡片标题在海报渐变遮罩上")
    check("U18 网格只留 4DGS chip", '<Chip tone={c.kind === "avatar" ? "muted" : "green"}>4DGS</Chip>' in w
          and "c.chips.map((ch) => <Chip" not in w,
          "网格不再渲染多 chip")
    check("U19 网格 meta 行已删", "text-[11px] text-mist-200/60\">{c.meta}" not in w,
          "海报下方不再有独立 meta 行")

    # --- 阴性对照：面板回退到旧布局必须红 ---
    check("N2 面板改回左侧 → 必红", not ("absolute bottom-14 left-3 top-16" in w),
          "阴性对照：旧 left-3 布局可被检出")
    check("N3 信息卡恢复 → 必红", not ("bottom-14 right-4 max-w-xs rounded-lg" in w),
          "阴性对照：恢复信息卡可被检出")
    check("N4 header 改回独占行 → 必红", not ("flex flex-col bg-black" in w and "border-b border-white/10 bg-black/80 px-4 py-2.5" in w),
          "阴性对照：旧 flex-col header 可被检出")
    check("N5 网格 meta 行恢复 → 必红", not ('text-[11px] text-mist-200/60\">{c.meta}' in w),
          "阴性对照：恢复 meta 行可被检出")

    # --- 本轮：按钮纯图标 + 去 X + 名称中文 ---
    check("U20 返回/新窗口纯图标", 'aria-label="返回作品墙"' in w and 'aria-label="在新窗口打开"' in w
          and "<ArrowLeft size={14} />" in w and "<ExternalLink size={14} />" in w,
          "两个按钮仅图标 + aria/title 提示")
    check("U21 X 关闭按钮已删", "aria-label=\"关闭\"" not in w and "<X" not in w,
          "删除按钮与返回重复，已移除")
    check("U22 中文名映射", "const NAME_ZH: Record<string, string>" in w
          and 'new_jazz: "新爵士"' in w and 'Singer: "歌手"' in w,
          "catalog 英文 slug → 界面中文名")
    check("U23 中文化保留英文检索", "searchKey: `${x.title} ${x.id}`" in w
          and "c.searchKey.toLowerCase().includes(s)" in w,
          "搜索仍可用英文 slug")
    check("N6 X 按钮恢复 → 必红", not ('aria-label="关闭"' in w), "阴性对照：恢复 X 按钮可被检出")
    check("N7 中文映射删除 → 必红", "const NAME_ZH" in w, "阴性对照：删掉映射可被检出")

    # --- 本轮：单一连续网格，消除分组尾行空档 ---
    check("U24 单一连续网格", "grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-4" in w
          and "groups.map(([group, list]" not in w,
          "所有卡片一个 grid，不再按分组各自起行")
    check("U25 分组变量已删", "const groups = useMemo" not in w, "无残留分组计算")
    check("U26 分组信息不丢", "title={`${c.group} · ${c.meta}`}" in w,
          "分组移到卡片 tooltip，仍可查")
    check("N8 分组 section 恢复 → 必红", not ("<section key={group}" in w),
          "阴性对照：恢复分组 section 可被检出")

    passed = sum(1 for _, ok, _ in results if ok)
    total = len(results)
    print(f"\n=== gracia wall ui: {passed}/{total} ===")
    if passed != total:
        for cid, ok, msg in results:
            if not ok:
                print(f"  FAIL {cid}: {msg}")
        return 1
    print("ALL PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
