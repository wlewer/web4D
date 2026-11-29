#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
镜头稳定性静态判据（v0.9.29 · 2026-11-17）

锁住用户反馈的「飘逸 / 乱动 / 拖拽镜头跳变」修复，防止回归。

三个根因与对应判据：
  R1 真运动资产叠加相机环绕  -> O1：只有静态场景资产(rocket/合成 proc)默认 autoOrbit
  R2 按住拖拽超过 3.5s 后环绕抢回相机 -> O2/O3/O4：按住期间绝对让位 + 松手才恢复
  R3 加载后 60/600ms 无条件重置机位 -> O5/O6：用户接管后兜底让位，resetView 显式交还

阴性对照：把任一修复改回旧写法，对应判据必须变红。
"""
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[1]
BOOT = ROOT / "4dgs-viewer" / "src" / "web4d-boot.ts"

FAILURES = []


def check(name: str, ok: bool, detail: str = "") -> None:
    print(("PASS " if ok else "FAIL ") + name + (("  | " + detail) if detail else ""))
    if not ok:
        FAILURES.append(name)


def asset_block(text: str, key: str) -> str:
    """取 ASSETS 表中某个 key 的对象体（到下一个顶层 `},` 为止）。"""
    m = re.search(r"\n  " + re.escape(key) + r": \{", text)
    if not m:
        return ""
    start = m.end()
    end = re.search(r"\n  \},", text[start:])
    return text[start:start + (end.start() if end else 1500)]


def asset_orbit(text: str, key: str):
    block = asset_block(text, key)
    m = re.search(r"autoOrbit:\s*(true|false)", block)
    return m.group(1) if m else None


def evaluate(text: str) -> dict:
    """返回全部判据的布尔值，供基线与阴性对照共用。"""
    out = {}
    expected = {
        "proc": "true",       # 程序化合成，无真实运动，展示用
        "real": "false",
        "strict": "false",
        "hq": "false",        # 真运动 + 真门控，再转相机 = 双重运动
        "rocket": "true",     # 唯一静态场景 + 官方相机环绕资产
        "wedding4d": "false",
        "c4d": "false",
    }
    for key, want in expected.items():
        out["O1." + key] = (asset_orbit(text, key) == want)

    # 必须匹配真实代码行：把守卫注释掉后子串仍在文本里，用 `in` 会假绿。
    out["O2.autoOrbitStep 守卫"] = bool(
        re.search(r"^\s*if \(orbitHeld\) return;", text, re.M)
    )
    out["O3.pointerup 释放"] = "addEventListener('pointerup', releaseAutoOrbit" in text
    out["O3.pointercancel 释放"] = "addEventListener('pointercancel', releaseAutoOrbit" in text
    out["O4.只认画布指针"] = (
        "function onCanvasPointerDown" in text
        and "e.target !== document.getElementById('canvas')" in text
    )
    out["O5.机位兜底让位"] = bool(
        re.search(r"^\s*if \(userTookControl\) return;", text, re.M)
    )
    out["O6.resetView 交还"] = text.count("userTookControl = false") >= 3
    out["O7.orbit=0 覆盖"] = "orbitParam === '0' ? false" in text
    out["O8.按钮文案同步"] = "orbitBtn.textContent = orbitEnabled ?" in text
    return out


def main() -> int:
    if not BOOT.exists():
        print("FAIL 源码不存在: " + str(BOOT))
        return 1
    src = BOOT.read_text(encoding="utf-8")
    base = evaluate(src)
    for name, ok in base.items():
        check(name, ok, "" if ok else "见 web4d-boot.ts")

    # ---- 阴性对照：改回旧写法必须变红 ----
    neg_hold = evaluate(src.replace("if (orbitHeld) return;", "// if (orbitHeld) return;", 1))
    check("N1 去掉按住守卫必红", not neg_hold["O2.autoOrbitStep 守卫"])

    neg_ctrl = evaluate(src.replace("if (userTookControl) return;", "", 1))
    check("N2 去掉机位兜底守卫必红", not neg_ctrl["O5.机位兜底让位"])

    # 把 hq 块里的 false 改回 true（只改 hq 块，不误伤 real）
    hq = asset_block(src, "hq")
    hq_old = hq.replace("autoOrbit: false", "autoOrbit: true", 1)
    neg_orbit = evaluate(src.replace(hq, hq_old, 1))
    check("N3 HQ 恢复叠加环绕必红", not neg_orbit["O1.hq"])

    neg_wheel = evaluate(src.replace("addEventListener('pointerup', releaseAutoOrbit, { passive: true });\n", "", 1))
    check("N4 去掉松手监听必红", not neg_wheel["O3.pointerup 释放"])

    total = len(base) + 4
    print("\n%d/%d PASS" % (total - len(FAILURES), total))
    return 1 if FAILURES else 0


if __name__ == "__main__":
    sys.exit(main())
