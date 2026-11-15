#!/usr/bin/env python3
"""start-4dgs.bat 静态判据（防止编辑器/协作方把批处理改坏）

一次真实故障催生了本脚本：start-4dgs.bat 被存成 UTF-8 + LF 后双击闪退，
cmd 打印出 'latting' / 'ly)' / '4DV' / "此时不应有 &&" 等一串诡异错误。
根因是两个独立问题叠加（最小复现见 verify/out/batlab 的四个样本）：

    UTF-8 + LF   → 崩得最惨（'chcp 65001 >nul' 被切成 'chcp 6' + '5001'）
    ASCII + LF   → 也崩（'echo 中文' 被切成 'echo 中' + '文测试' 当命令）
    UTF-8 + CRLF → 正常
    ASCII + CRLF → 正常

即：CRLF 是硬要求；纯 ASCII 是第二道保险（非 ASCII 会让 cmd 的读取指针
按"字符数"而非"字节数"推进，导致后续行从中间被截断）。

用法：
    .venv\\Scripts\\python.exe verify/check_bat_lint.py
退出码 0 = 全部通过。
"""

from __future__ import annotations

import re
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TARGET = ROOT / "start-4dgs.bat"

results: list[tuple[bool, str, str]] = []


def check(name: str, ok: bool, detail: str = "") -> bool:
    results.append((ok, name, detail))
    return ok


# --------------------------------------------------------------------------
# 真实文件判据
# --------------------------------------------------------------------------
def lint_bytes(data: bytes, label: str) -> list[str]:
    """返回问题列表；空列表 = 合规。纯函数，方便对阴性对照样本复用。"""
    problems: list[str] = []
    if not data:
        return [f"{label}: 文件为空"]

    bare_lf = data.replace(b"\r\n", b"").count(b"\n")
    if bare_lf:
        problems.append(f"{label}: 有 {bare_lf} 个裸 LF（cmd 只认 CRLF，必须全部改为 CRLF）")

    stray_cr = data.replace(b"\r\n", b"").count(b"\r")
    if stray_cr:
        problems.append(f"{label}: 有 {stray_cr} 个游离 CR")

    non_ascii = sorted({b for b in data if b > 0x7F})
    if non_ascii:
        # 只报字节值，不尝试解码（解码本身就可能失败）
        problems.append(
            f"{label}: 含 {len(non_ascii)} 种非 ASCII 字节 {non_ascii[:6]}"
            "（中文说明请放 README-START.txt，不要写进 bat）"
        )

    text = data.decode("ascii", "replace")

    # \" 只在"用反斜杠冒充转义"时才是错的。但  =="\"  （比较末字符是否为
    # 反斜杠）是完全合法的写法：这里的反斜杠是字符串内容，前面的 \ 后面跟的
    # 引号是收尾引号，不是转义。先把这个合法模式抠掉再扫，否则判据假红。
    scrubbed = text.replace('=="\\"', '=="X"')
    for m in re.finditer(r'\\"', scrubbed):
        problems.append(
            f"{label}: 第 {scrubbed[:m.start()].count(chr(10)) + 1} 行用 \\\" 当转义 —— "
            "cmd 的转义符是 ^，\\\" 只是字面反斜杠加引号，会破坏引号配对"
            "（本仓库改用 start /d 避免嵌套）"
        )
        break

    if not data.rstrip().endswith(b"exit /b") and b"exit /b" not in data:
        problems.append(f"{label}: 没有 exit /b 出口，异常时可能直接关窗")

    # rem 行不"藏"cmd 元字符：解析器在 rem 执行前就按 & | < > ^ 切分，
    # 所以注释里写 && node foo 会真的执行 node foo。
    for no, line in enumerate(text.splitlines(), 1):
        s = line.strip()
        low = s.lower()
        if low.startswith("rem"):
            body = s[3:]
        elif s.startswith("::"):
            body = s[2:]
        else:
            continue
        offences = []
        if re.search(r"(?<!\^)&", body):
            offences.append("&")
        for ch in "|<>^":
            if ch in body:
                offences.append(ch)
        if '"' in body:
            offences.append('"')
        if offences:
            problems.append(
                f"{label}: 第 {no} 行注释含 cmd 元字符 {offences}，"
                f"会被真实执行或提前截断 -> {s[:70]}"
            )

    return problems


def main() -> int:
    print("start-4dgs.bat 静态判据")
    print("=" * 66)

    if not check("B0 start-4dgs.bat 存在", TARGET.exists(), str(TARGET)):
        return report()

    raw = TARGET.read_bytes()
    problems = lint_bytes(raw, "start-4dgs.bat")
    check("B1 纯 ASCII + 全 CRLF + 无 \\\" 转义", not problems, "; ".join(problems) or f"{len(raw)} bytes")

    text = raw.decode("ascii", "replace")

    # --- 结构性要求 -------------------------------------------------------
    check(
        "B2 开头 cd /d \"%~dp0\"（双击时工作目录 = 脚本目录）",
        'cd /d "%~dp0"' in text,
    )
    check(
        "B3 用 start /d 指定子进程工作目录（避免 cd && node 的嵌套引号）",
        "/d " in text and "cmd /k node" in text,
    )
    check(
        "B4 不允许出现 \"cd /d ... && node\" 的嵌套写法",
        "&& node" not in text,
    )
    check(
        "B5 服务窗口用 cmd /k（出错不关窗，错误信息留得住）",
        text.count("cmd /k") >= 4,
        f"cmd /k × {text.count('cmd /k')}",
    )

    # --- 失败路径必须都停住 ----------------------------------------------
    pauses = text.count("pause")
    blocks = [("node 缺失", ":no_node"), ("依赖缺失", ":missing")]
    all_have_pause = pauses >= 3
    check(
        "B6 三条出口都有 pause（node 缺失 / 依赖缺失 / 正常结束）",
        all_have_pause,
        f"pause × {pauses}（阈值 3：正常结尾 + 两个 :fail 分支）",
    )
    for label, marker in blocks:
        check(f"B7 存在 {label} 分支 {marker}", marker in text)

    # --- 自检能力 ---------------------------------------------------------
    check("B8 有端口探测子过程 :probe", ":probe" in text)
    check("B9 启动后打印逐服务状态表 :row", ":row" in text)
    check(
        "B10 端口被占用时跳过而不是再起一份（避免 EADDRINUSE 刷屏）",
        "[SKIP]" in text,
    )
    check(
        "B11 vite 带 --strictPort（端口被占要明确报错，不能悄悄换端口）",
        text.count("--strictPort") >= 2,
        f"--strictPort × {text.count('--strictPort')}",
    )
    check(
        "B12 不出现 ^) —— 块内 echo 转义右括号本身就是坏味道，改成不带括号的措辞",
        "^)" not in text,
    )

    # ----------------------------------------------------------------------
    # 阴性对照：把同一份合规文本故意改坏，lint 必须各自报错
    # ----------------------------------------------------------------------
    print("\n阴性对照（改坏后必须变红）")
    print("-" * 66)

    good = raw

    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td)

        # N1: 退回 LF 行尾
        n1 = tmp / "lf.bat"
        n1.write_bytes(good.replace(b"\r\n", b"\n"))
        p1 = lint_bytes(n1.read_bytes(), "N1")
        check("N1 LF 行尾必须被拒", any("裸 LF" in x for x in p1), p1[0] if p1 else "未报错")

        # N2: 塞进一个中文字符（模拟把说明写回 bat）
        n2 = tmp / "utf8.bat"
        n2.write_bytes(good.replace(b"@echo off", b"@echo off\r\nrem \xe4\xb8\xad\xe6\x96\x87", 1))
        p2 = lint_bytes(n2.read_bytes(), "N2")
        check("N2 非 ASCII 字节必须被拒", any("非 ASCII" in x for x in p2), p2[0] if p2 else "未报错")

        # N3: 用 \" 当转义
        n3 = tmp / "quote.bat"
        n3.write_bytes(good + b'\r\nrem start "t" cmd /k "cd /d \\"%ROOT%\\" && node a.js"\r\n')
        p3 = lint_bytes(n3.read_bytes(), "N3")
        check("N3 \\\" 转义必须被拒", any('\\"' in x for x in p3), p3[0] if p3 else "未报错")

        # N4: 对照 —— 未改坏的原件必须通过（证明 N1-N3 不是"永远报错"）
        check("N4 未改坏的原件必须通过（防止判据恒真）", not lint_bytes(good, "N4"))

        # N5: 注释里夹带元字符（本次真实踩到的坑：rem 行写 && node 会真执行）
        n5 = tmp / "remmeta.bat"
        n5.write_bytes(good.replace(b"rem  web4D launcher", b"rem  web4D launcher: cd /d x && node a.js", 1))
        p5 = lint_bytes(n5.read_bytes(), "N5")
        check("N5 注释含 && 必须被拒", any("注释含 cmd 元字符" in x for x in p5), p5[0] if p5 else "未报错")

    return report()


def report() -> int:
    print()
    bad = [r for r in results if not r[0]]
    for ok, name, detail in results:
        mark = "  OK  " if ok else " FAIL "
        print(f"[{mark}] {name}" + (f"  -> {detail}" if detail else ""))
    print()
    print(f"结果：{len(results) - len(bad)}/{len(results)} 通过")
    if bad:
        print("失败项：")
        for _, name, detail in bad:
            print(f"  - {name}  {detail}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
