"""
静态验收：/player 布局重构（分组页签 + 三组工具条 + 模式降噪）。
每条判据带阴性对照：改回旧布局写法必须变红。
用法：python verify/check_player_layout.py
"""
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "frontend/src/pages/Player.tsx"
s = SRC.read_text(encoding="utf-8")

results: list[tuple[str, bool, str]] = []


def check(name: str, ok: bool, detail: str = "") -> None:
    results.append((name, bool(ok), detail))


# --- L1 短名映射存在且作用在页签按钮上 ---
check("L1 TAB_SHORT 映射定义", "const TAB_SHORT: Partial<Record<RenderMode, string>>" in s)
check("L2 长名被缩写", '"gracia-fashion": "Gracia 时装"' in s)
check("L3 页签按钮用短名渲染", "TAB_SHORT[s.key] ?? s.label" in s)
check("L4 title 保留完整说明", "title={s.title ?? s.label}" in s)

# --- L5 页签两组 + 分隔线 ---
check("L5 页签按索引分两组", "RENDER_SOURCES.slice(0, 3).map(tabButton)" in s
      and "RENDER_SOURCES.slice(3).map(tabButton)" in s)
check("L6 组间竖线分隔", re.search(r"h-4 w-px shrink-0 bg-white/15", s) is not None)

# --- L7 工具条三组标签 ---
for label in ("素材源", "引擎", "播放"):
    check(f"L7 组标签[{label}]", f'{{groupLabel("{label}")}}' in s)
check("L8 groupLabel 辅助函数", "const groupLabel = (text: string)" in s)

# --- L9 引擎组只在 gs 模式 ---
check("L9 引擎组模式条件", "GS_ENABLED && activeMode === \"gs\"" in s
      and "border-primary/25 bg-primary/[0.04]" in s)

# --- L10 播放组在 vendor embed 隐藏（与底部控制条一致） ---
check("L10 播放组降噪", "!isVendorEmbed && (\n        <div className=\"flex items-center gap-1.5 rounded-xl" in s)

# --- L11 独立窗口归位引擎组（不再常驻 ml-auto） ---
check("L11 独立窗口归位", s.count("独立窗口 ↗") == 1 and "自研引擎独立窗口 ↗" not in s
      and "ml-auto flex h-8 items-center rounded-lg border border-primary/40" not in s)

# --- L12 素材源组常驻（不断 manifest 功能链） ---
check("L12 素材源组无隐藏条件", re.search(
    r"素材源组常驻[\s\S]{0,200}<div className=\"flex min-w-0 items-center gap-1\.5 rounded-xl border border-white/\[0\.06\]", s
) is not None)

# --- 阴性对照：改回旧写法必须变红 ---
mutations = {
    "N1 去掉短名映射": (s.replace("TAB_SHORT[s.key] ?? s.label", "s.label"), "L3"),
    "N2 去掉分组分隔": (s.replace('<span className="mx-1 h-4 w-px shrink-0 bg-white/15" aria-hidden />', ""), "L6"),
    "N3 播放组恢复常驻": (s.replace("!isVendorEmbed && (\n        <div className=\"flex items-center gap-1.5 rounded-xl",
                                   "<div className=\"flex items-center gap-1.5 rounded-xl"), "L10"),
    "N4 去掉组标签": (s.replace('{groupLabel("引擎")}', ""), "L7"),
}
for name, (mutated, target) in mutations.items():
    # 直接对 mutated 文本复跑对应判据逻辑
    if target == "L3":
        ok = "TAB_SHORT[s.key] ?? s.label" not in mutated
    elif target == "L6":
        ok = "bg-white/15" not in mutated
    elif target == "L10":
        ok = "!isVendorEmbed && (\n        <div className=\"flex items-center gap-1.5 rounded-xl" not in mutated
    else:
        ok = '{groupLabel("引擎")}' not in mutated
    check(name, ok, "阴性对照：改回旧写法可被检出")

failed = [n for n, ok, _ in results if not ok]
for n, ok, detail in results:
    print(f"{'PASS' if ok else 'FAIL'} {n:32} {detail}")
print(f"\nplayer layout: {len(results) - len(failed)}/{len(results)} {'ALL PASS' if not failed else 'FAILED'}")
raise SystemExit(1 if failed else 0)
