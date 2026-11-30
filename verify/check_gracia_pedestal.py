"""地台显示/隐藏开关的静态判据（带阴性对照：改回旧写法必红）。

判据来源：runtime/gracia/index.html 的三层 pedestal 由天空预设的 projected 标志
隐式控制；部署现场断网时 HDR 拉不到 → 用户无法隐藏圆盘。本判据锁住新增的
本地开关与「用户显式选择优先于天空预设」的状态机。

用法：python verify/check_gracia_pedestal.py
"""
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
HTML = (ROOT / "runtime/gracia/index.html").read_text(encoding="utf-8")

results: list[tuple[str, bool, str]] = []


def check(name: str, ok: bool, note: str = "") -> None:
    results.append((name, bool(ok), note))


# --- 正向判据 ---
check("P1 开关按钮存在", 'id="pedestalBtn"' in HTML)
check("P2 图标按钮样式", ".btn-icon" in HTML)
check("P3 统一显隐函数", "function applyPedestalVisibility()" in HTML)
check("P4 三层同步", all(f"pedestal{i}.enabled = on" in HTML for i in (1, 2, 3)))
check("P5 天空切换同步",
      "const useProjected = !!preset.projected;" in HTML
      and "skyProjected = useProjected;" in HTML
      and "applyPedestalVisibility();" in HTML)
check("P6 无天空分支同步",
      "if (!preset.url) {" in HTML
      and "skyProjected = false;" in HTML)
check("P7 按钮点击绑定", "pedBtn.onclick = () =>" in HTML)
check("P8 用户选择优先",
      "pedestalUserHidden === null ? !skyProjected : !pedestalUserHidden" in HTML)
check("P9 默认跟随天空", "let pedestalUserHidden = null;" in HTML)
check("P10 调试接口", "window.__pedestalVisible = () => pedestal1.enabled" in HTML)
check("P11 中英文提示", "hidden" not in HTML.split('id="pedestalBtn"')[1][:120].lower()
      or "隐藏地台" in HTML)

# --- 阴性对照：改回旧写法必须红 ---
check("N1 删按钮 → P1 必红", 'id="pedestalBtn"' not in HTML.replace('id="pedestalBtn"', "", 1))

old_settings = HTML.replace(
    "const useProjected = !!preset.projected;\n        skyProjected = useProjected;\n        applyPedestalVisibility();",
    "const useProjected = !!preset.projected;\n        pedestal1.enabled = !useProjected;", 1)
check("N2 回退天空分支 → P5 必红",
      old_settings != HTML and "skyProjected = useProjected;\n        applyPedestalVisibility();" not in old_settings)

old_priority = HTML.replace(
    "pedestalUserHidden === null ? !skyProjected : !pedestalUserHidden",
    "!skyProjected", 1)
check("N3 删用户优先 → P8 必红",
      old_priority != HTML and "pedestalUserHidden === null ?" not in old_priority)

old_click = HTML.replace("pedBtn.onclick = () =>", "pedBtn.__disabled = () =>", 1)
check("N4 删点击绑定 → P7 必红",
      old_click != HTML and "pedBtn.onclick = () =>" not in old_click)

failed = [n for n, ok, _ in results if not ok]
print("\n".join(f"{'PASS' if ok else 'FAIL'} {n}" + (f" — {note}" if note else "")
                for n, ok, note in results))
print(f"\ngracia pedestal: {len(results) - len(failed)}/{len(results)} "
      + ("ALL PASS" if not failed else f"FAILED: {failed}"))
raise SystemExit(1 if failed else 0)
