#!/usr/bin/env python
"""极简 WASM 段/导入/导出表解析器（只读，用于取证 Gracia 解码器可调用面）

为什么需要它：判断「能否借官方 wasm 当解码器」的关键前提是——
  ① 有哪些宿主导入（是否有 IO / fetch / 文件系统能力可注入）
  ② 有哪些导出函数（是否有可调用的 open/decode 入口）

用法：
  python verify/wasm_sections.py verify/out/gracia-store/forensics/gracia_core.wasm
  python verify/wasm_sections.py <wasm> --grep open
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

SEC_NAMES = {
    0: "custom", 1: "type", 2: "import", 3: "function", 4: "table", 5: "memory",
    6: "global", 7: "export", 8: "start", 9: "element", 10: "code", 11: "data", 12: "datacount",
}


def uleb(d: bytes, i: int) -> tuple[int, int]:
    r = 0
    s = 0
    while True:
        b = d[i]
        i += 1
        r |= (b & 0x7F) << s
        if not b & 0x80:
            return r, i
        s += 7


def read_name(d: bytes, i: int) -> tuple[str, int]:
    n, i = uleb(d, i)
    return d[i:i + n].decode("utf-8", "replace"), i + n


def sections(d: bytes) -> dict[int, tuple[int, int]]:
    got: dict[int, tuple[int, int]] = {}
    i = 8
    while i < len(d):
        sid = d[i]
        i += 1
        size, i = uleb(d, i)
        end = i + size
        if end > len(d):
            print(f"!! section {sid} 声明 {size} 越界（剩余 {len(d)-i}），解析中止")
            break
        got.setdefault(sid, (i, size))
        i = end
    return got


def parse_imports(d: bytes, start: int, size: int) -> list[tuple[str, str, int]]:
    i, end = start, start + size
    out = []
    while i < end:
        mod, i = read_name(d, i)
        fld, i = read_name(d, i)
        kind = d[i]
        i += 1
        if kind == 0:      # func: typeidx
            _, i = uleb(d, i)
        elif kind == 1:    # table: reftype + limits
            i += 1
            flag = d[i]
            i += 1
            _, i = uleb(d, i)
            if flag:
                _, i = uleb(d, i)
        elif kind == 2:    # mem: limits
            flag = d[i]
            i += 1
            _, i = uleb(d, i)
            if flag:
                _, i = uleb(d, i)
        elif kind == 3:    # global: valtype + mut
            i += 2
        out.append((mod, fld, kind))
    return out


def parse_exports(d: bytes, start: int, size: int) -> list[tuple[str, int, int]]:
    i = start
    n, i = uleb(d, i)
    out = []
    for _ in range(n):
        nm, i = read_name(d, i)
        kind = d[i]
        i += 1
        idx, i = uleb(d, i)
        out.append((nm, kind, idx))
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("wasm")
    ap.add_argument("--grep", default="", help="只显示名字含该子串的导出/导入")
    args = ap.parse_args()

    d = Path(args.wasm).read_bytes()
    if d[:4] != b"\x00asm":
        print("不是 wasm 文件")
        return 1
    print(f"{args.wasm}  version={int.from_bytes(d[4:8],'little')}  size={len(d):,}")

    got = sections(d)
    print("\n--- sections ---")
    for k in sorted(got):
        print(f"  {SEC_NAMES.get(k, f'custom#{k}'):<10} size={got[k][1]:,}")

    if 2 in got:
        imps = parse_imports(d, *got[2])
        mods = {}
        for m, f, k in imps:
            mods.setdefault(m, []).append(f)
        print(f"\n--- imports ({len(imps)}) ---")
        for m, fs in mods.items():
            print(f"  {m}: {len(fs)} 项")
            for f in fs[:12]:
                print(f"      {f}")

    if 7 in got:
        exps = parse_exports(d, *got[7])
        funcs = [e for e in exps if e[1] == 0]
        print(f"\n--- exports ({len(exps)}，其中函数 {len(funcs)}) ---")
        pat = args.grep.lower()
        for nm, kind, idx in exps:
            if pat and pat not in nm.lower():
                continue
            tag = {0: "func", 1: "table", 2: "mem", 3: "global"}.get(kind, str(kind))
            print(f"  [{tag:<6}] {nm}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
