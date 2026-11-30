"""从 Gracia 官方 WebCore 里抽出内嵌 WASM，读取其字符串表。

目的：确认 mint 解码后的原语结构 —— 是「每 splat 的 pos/rot/scale/opacity/SH」
还是别的；以及有没有逐点的时间/运动字段（即是不是真 4D）。

这是对**公开可获取的前端产物**做格式取证，不涉及绕过任何鉴权。
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "runtime/gracia" / "dist" / "GraciaWebCore.js"
OUT = ROOT / "verify" / "out" / "gracia-store" / "forensics"
OUT.mkdir(parents=True, exist_ok=True)


def main() -> int:
    raw = SRC.read_bytes()
    # Emscripten 的 binaryDecode('...')：低 8 位即原字节
    mark = b"binaryDecode('"
    idx = raw.find(mark)
    if idx < 0:
        print("未找到 binaryDecode 调用")
        return 1
    start = idx + len(mark)
    end = raw.find(b"')", start)
    if end < 0:
        print("未找到结束引号")
        return 1
    blob = raw[start:end]
    # 单引号转义
    blob = blob.replace(b"\\'", b"'")
    print(f"内嵌 wasm 字节数: {len(blob)}")
    print(f"魔数: {blob[:4].hex()}  {'✔ \\0asm' if blob[:4] == b'\\0asm' else '✘'}")
    (OUT / "gracia_core.wasm").write_bytes(blob)

    # 抽取可打印 ASCII 串（>=4）
    strings = re.findall(rb"[\x20-\x7e]{4,}", blob)
    texts = [s.decode("ascii", "replace") for s in strings]
    print(f"可打印串: {len(texts)}")

    keys = ["splat", "Splat", "shN", "SH", "motion", "time", "duration", "scale",
            "rot", "quat", "opac", "position", "frame", "keyframe", "delta",
            "zstd", "lz4", "block", "chunk", "rigel", "mint"]
    print()
    for k in keys:
        hits = [t for t in texts if k in t]
        if not hits:
            continue
        uniq = sorted(set(hits))[:14]
        print(f"[{k}] {len(hits)} 条，样例:")
        for u in uniq:
            print("    ", u[:110])
        print()

    (OUT / "wasm-strings.txt").write_text("\n".join(texts), encoding="utf-8")
    print(f"全部字符串已写入 {OUT / 'wasm-strings.txt'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
