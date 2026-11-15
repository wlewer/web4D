#!/usr/bin/env python3
"""启动链路的静态判据（start-4dgs.bat + tools/dev-server.mjs）

一次真实故障催生了本脚本：start-4dgs.bat 被存成 UTF-8 + LF 后双击闪退，
cmd 打印出 'latting' / 'ly)' / '4DV' / "此时不应有 &&" 等一串诡异错误。
根因是两个独立问题叠加（最小复现见注释里的四格对照）：

    UTF-8 + LF   → 崩得最惨（'chcp 65001 >nul' 被切成 'chcp 6' + '5001'）
    ASCII + LF   → 也崩（'echo 中文' 被切成 'echo 中' + '文测试' 当命令）
    UTF-8 + CRLF → 正常
    ASCII + CRLF → 正常

即：CRLF 是硬要求；纯 ASCII 是第二道保险（非 ASCII 会让 cmd 的读取指针
按"字符数"而非"字节数"推进，导致后续行从中间被截断）。

后来启动方式从"开 4 个窗口"改成"1 个窗口 + 子进程复用"，bat 退化成薄壳，
真正的多路复用逻辑搬到 tools/dev-server.mjs。所以判据也分两层：
bat 管编码与外壳，mjs 管"多进程共享一个终端"的那些坑
（vite 互相清屏、单独 \r 把日志挤成一行、非 TTY 却写 ANSI 色码）。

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
BAT = ROOT / "start-4dgs.bat"
MJS = ROOT / "tools" / "dev-server.mjs"

results: list[tuple[bool, str, str]] = []


def check(name: str, ok: bool, detail: str = "") -> bool:
    results.append((ok, name, detail))
    return ok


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
        problems.append(
            f"{label}: 含 {len(non_ascii)} 种非 ASCII 字节 {non_ascii[:6]}"
            "（中文说明请放 README-START.txt，不要写进 bat）"
        )

    text = data.decode("ascii", "replace")

    # \" 只在"用反斜杠冒充转义"时才是错的。但  =="\"  （比较末字符是否为
    # 反斜杠）是完全合法的写法：反斜杠是字符串内容，后面跟的是收尾引号。
    # 先把这个合法模式抠掉再扫，否则判据假红。
    scrubbed = text.replace('=="\\"', '=="X"')
    for m in re.finditer(r'\\"', scrubbed):
        problems.append(
            f"{label}: 第 {scrubbed[:m.start()].count(chr(10)) + 1} 行用 \\\" 当转义 —— "
            "cmd 的转义符是 ^，\\\" 只是字面反斜杠加引号，会破坏引号配对"
        )
        break

    if b"exit /b" not in data:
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


def code_lines(text: str) -> list[tuple[int, str]]:
    """去掉注释行后的 (行号, 内容)，用于只关心"真的会执行什么"的判据。"""
    out = []
    for no, line in enumerate(text.splitlines(), 1):
        s = line.strip()
        low = s.lower()
        if low.startswith("rem") or s.startswith("::") or low.startswith("@echo"):
            continue
        out.append((no, s))
    return out


def main() -> int:
    print("启动链路静态判据（bat 外壳 + 单窗口启动器）")
    print("=" * 70)

    # =================== 第一层：start-4dgs.bat ==========================
    if not check("B0 start-4dgs.bat 存在", BAT.exists(), str(BAT)):
        return report()

    raw = BAT.read_bytes()
    problems = lint_bytes(raw, "start-4dgs.bat")
    check("B1 纯 ASCII + 全 CRLF + 无 \\\" 转义 + 注释无元字符",
          not problems, "; ".join(problems) or f"{len(raw)} bytes")

    text = raw.decode("ascii", "replace")
    body = code_lines(text)
    joined = "\n".join(s for _, s in body)

    check("B2 开头 cd /d \"%~dp0\"（双击时工作目录 = 脚本目录）",
          'cd /d "%~dp0"' in joined)
    check("B3 转调 tools\\dev-server.mjs（逻辑不在 bat 里堆）",
          "tools\\dev-server.mjs" in joined)

    # 单窗口约束：不许再出现  start "标题" cmd /k 之类的开窗写法
    opens_window = [f"第{n}行: {s}" for n, s in body
                    if re.match(r"^start\b", s, re.I) and re.search(r"cmd\s*/[kc]", s, re.I)]
    check("B4 不开新控制台窗口（单窗口约束）", not opens_window,
          opens_window[0] if opens_window else "")

    check("B5 预检 node 是否存在（where node）", re.search(r"\bwhere node\b", joined) is not None)

    pauses = joined.count("pause")
    check("B6 失败出口有 pause（node 缺失 + 启动器异常）", pauses >= 2, f"pause × {pauses}")

    check("B7 参数透传给启动器（--no-open / --dry-run）", "%*" in joined)

    # =================== 第二层：tools/dev-server.mjs ===================
    if not check("M0 tools/dev-server.mjs 存在", MJS.exists(), str(MJS)):
        return report()

    mjs = MJS.read_text(encoding="utf-8")

    check("M1 不再自己开控制台窗口（不 spawn cmd /k）",
          re.search(r"cmd['\"]?\s*,\s*\[[^\]]*/k", mjs) is None)

    clears = len(re.findall(r"'--clearScreen'\s*,\s*'false'", mjs))
    check("M2 每个 vite 都带 --clearScreen false（否则两个 vite 互相清屏）",
          clears >= 2, f"命中 {clears} 处（需要 2 个 vite）")

    strict = mjs.count("'--strictPort'")
    check("M3 每个 vite 都带 --strictPort（端口被占要报错，不能悄悄换端口）",
          strict >= 2, f"命中 {strict} 处")

    check("M4 SIGINT 与 SIGTERM 都处理（Ctrl+C 一次停全部）",
          "SIGINT" in mjs and "SIGTERM" in mjs)

    check("M5 端口已占用则复用，不重复起第二份",
          "复用正在运行的实例" in mjs or "端口已被占用" in mjs)

    check("M6 单独的 \\r 也当行分隔（vite 进度刷新会把日志挤成一行）",
          re.search(r"split\(/\\r\\n\|\\n\|\\r/\)", mjs) is not None)

    check("M7 输出非 TTY 时不着色（日志文件里不该出现 ANSI 色码）",
          "stdout.isTTY" in mjs)

    check("M8 子进程输出被显式接管并按行加前缀",
          "pipeWithPrefix" in mjs and re.search(r"\[\$\{svc\.port\}\]", mjs) is not None)

    # =================== 阴性对照 ========================================
    print("\n阴性对照（改坏后必须变红）")
    print("-" * 70)

    good = raw
    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td)

        n1 = tmp / "lf.bat"
        n1.write_bytes(good.replace(b"\r\n", b"\n"))
        p1 = lint_bytes(n1.read_bytes(), "N1")
        check("N1 LF 行尾必须被拒", any("裸 LF" in x for x in p1), p1[0] if p1 else "未报错")

        n2 = tmp / "utf8.bat"
        n2.write_bytes(good.replace(b"@echo off", b"@echo off\r\nrem \xe4\xb8\xad\xe6\x96\x87", 1))
        p2 = lint_bytes(n2.read_bytes(), "N2")
        check("N2 非 ASCII 字节必须被拒", any("非 ASCII" in x for x in p2), p2[0] if p2 else "未报错")

        n3 = tmp / "quote.bat"
        n3.write_bytes(good + b'\r\nrem start "t" cmd /k "cd /d \\"%ROOT%\\" && node a.js"\r\n')
        p3 = lint_bytes(n3.read_bytes(), "N3")
        check("N3 \\\" 转义必须被拒", any('\\"' in x for x in p3), p3[0] if p3 else "未报错")

        check("N4 未改坏的原件必须通过（防止判据恒真）", not lint_bytes(good, "N4"))

        n5 = tmp / "remmeta.bat"
        n5.write_bytes(good.replace(b"rem  web4D launcher", b"rem  web4D launcher: cd /d x && node a.js", 1))
        p5 = lint_bytes(n5.read_bytes(), "N5")
        check("N5 注释含 && 必须被拒", any("注释含 cmd 元字符" in x for x in p5), p5[0] if p5 else "未报错")

        # N6：把启动器里的 --clearScreen 去掉，M2 必须变红。
        # 这两个 vite 若都清屏，后启动的会把先启动的日志擦干净，排查时看到空窗口。
        n6 = mjs.replace("'--clearScreen', 'false'", "")
        clears6 = len(re.findall(r"'--clearScreen'\s*,\s*'false'", n6))
        check("N6 去掉 --clearScreen 后 M2 判定应变红", clears6 < 2, f"命中 {clears6} 处")

        # N7：把单独的 \r 从分隔符里去掉，M6 必须变红
        n7 = mjs.replace(r"split(/\r\n|\n|\r/)", r"split(/\r?\n/)")
        check("N7 去掉 \\r 分隔后 M6 判定应变红",
              re.search(r"split\(/\\r\\n\|\\n\|\\r/\)", n7) is None)

        # N8：在 bat 里重新塞回开窗写法，B4 必须变红
        n8 = (good.replace(b"exit /b 0",
                           b'start "x" cmd /k node a.js\r\nexit /b 0', 1))
        body8 = code_lines(n8.decode("ascii", "replace"))
        opens8 = [s for _, s in body8 if re.match(r"^start\b", s, re.I) and re.search(r"cmd\s*/[kc]", s, re.I)]
        check("N8 重新开窗写法必须被 B4 抓住", bool(opens8), opens8[0] if opens8 else "未抓到")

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
