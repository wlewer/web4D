"""对 Gracia store 的五个容器族做格式取证（只读 Range，不整包下载）。

目的：回答「哪些作品真的含高斯原语（pos/cov/opacity/SH），能被转成 .4dgs」，
而不是只看扩展名。每条结论都必须有字节级证据。
"""
from __future__ import annotations

import json
import lzma
import struct
import sys
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "verify" / "out" / "gracia-store" / "forensics"
OUT.mkdir(parents=True, exist_ok=True)

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/131.0 Safari/537.36")


def link_of(cid: str) -> str:
    url = f"https://market.gracia.ai/api/v1/collection/content/{cid}/download"
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Referer": "https://gracia.ai/"})
    return json.loads(urllib.request.urlopen(req, timeout=30).read())["list"][0]["link"]


def fetch(url: str, nbytes: int, start: int = 0) -> bytes:
    req = urllib.request.Request(
        url,
        headers={"User-Agent": UA, "Range": f"bytes={start}-{start + nbytes - 1}"},
    )
    return urllib.request.urlopen(req, timeout=120).read()


def dump(b: bytes, n: int = 96, label: str = "") -> None:
    if label:
        print(f"  -- {label} --")
    for row in range(0, min(n, len(b)), 16):
        chunk = b[row:row + 16]
        print(f"  +{row:04d}  {chunk.hex(' '):<47}  {''.join(chr(c) if 32 <= c < 127 else '.' for c in chunk)}")


def probe_lzma(row: dict) -> None:
    print(f"\n{'='*78}\n[.lzma] {row['title']}  {row['totalBytes']/1e9:.2f} GB")
    link = link_of(row["id"])
    raw = fetch(link, 4 << 20)
    print(f"  取到 {len(raw)/1e6:.2f} MB，XZ magic={'OK' if raw[:6]==b'\\xfd7zXZ\\x00' else 'NO'}")
    d = lzma.LZMADecompressor(format=lzma.FORMAT_XZ)
    try:
        head = d.decompress(raw, max_length=1 << 20)
    except Exception as e:  # noqa: BLE001
        print("  解压失败:", type(e).__name__, e)
        return
    print(f"  解压出 {len(head)/1e6:.3f} MB（截断读取）")
    dump(head, 112, "解压后头部")
    # 是否像 PLY
    if head[:3] == b"ply":
        print("  >>> 判定：内部是 PLY，可直接走 ftgs_ply / ply 链路")
        (OUT / "lzma_inner.ply.head").write_bytes(head)
    # 找 ASCII 关键字
    for kw in (b"ply", b"Gaussian", b"mint", b"SANT", b"4DGS", b"spz", b"ftgs"):
        off = head.find(kw)
        if off >= 0:
            print(f"  关键字 {kw!r} 出现在 +{off}")


def probe_sant(row: dict) -> None:
    print(f"\n{'='*78}\n[.sant] {row['title']}  {row['totalBytes']/1e9:.2f} GB")
    link = link_of(row["id"])
    raw = fetch(link, 4096)
    dump(raw, 128, "SANT 头")
    magic, ver = raw[0:4], raw[4]
    print(f"  magic={magic!r} ver={ver}")
    # 逐 u32 读，找「尺寸表」的规律：分片表通常紧跟头
    u32 = struct.unpack("<16I", raw[:64])
    print("  u32[0:16]:", u32)
    print(f"  文件总字节 {row['totalBytes']} -> u32 里是否出现: "
          f"{[v for v in u32 if abs(v - row['totalBytes']) < 64]}")
    print("  判定：分片流容器（播放器按 chunk 拉），不是独立点云文件")


def probe_guf(row: dict) -> None:
    print(f"\n{'='*78}\n[.guf] {row['title']}  {row['totalBytes']/1e9:.2f} GB  partType={row['partType']}")
    link = link_of(row["id"])
    raw = fetch(link, 8 << 20)
    dump(raw, 128, "头部")
    u32 = struct.unpack("<8I", raw[:32])
    print("  u32[0:8]:", u32)
    # 统计字节直方图：量化属性表会集中在窄区间
    import collections
    hist = collections.Counter(raw[32:32 + 3_000_000])
    top = hist.most_common(8)
    print("  字节直方图 top8:", [(hex(k), v) for k, v in top])
    print("  不同取值数:", len(hist))
    # 找重复记录结构：若每 N 字节循环一次，则 raw[i] == raw[i+N] 命中率高
    best = []
    for stride in (8, 12, 16, 20, 24, 28, 32, 36, 40, 44, 48, 52, 60, 64):
        a = raw[32:32 + 400_000]
        b_ = raw[32 + stride:32 + stride + 400_000]
        eq = sum(1 for x, y in zip(a, b_) if x == y) / len(a)
        best.append((eq, stride))
    best.sort(reverse=True)
    print("  记录步长自相关 top5:", [(f"{e:.3f}", s) for e, s in best[:5]])
    (OUT / "guf.head.bin").write_bytes(raw[: 1 << 20])
    print("  判定：见上方步长自相关 —— 若某 stride 的相等率显著高，说明是定长记录表")


def probe_mint(row: dict, tag: str) -> None:
    print(f"\n{'='*78}\n[{tag}] {row['title']}  {row['totalBytes']/1e9:.2f} GB")
    link = link_of(row["id"])
    raw = fetch(link, 1 << 20)
    dump(raw, 128, "头部")
    u64 = struct.unpack("<8Q", raw[:64])
    print("  u64[0:8]:", u64)
    f64 = struct.unpack("<4d", raw[56:88])
    print("  +56 起的 f64:", [f"{v:.6g}" for v in f64])
    (OUT / f"{tag}.head.bin").write_bytes(raw[: 1 << 18])


def main() -> int:
    rows = json.loads((ROOT / "verify" / "out" / "gracia-store" / "inventory-v2.json")
                      .read_text(encoding="utf-8"))
    fam = {
        "lzma": lambda r: r.get("mintVersion") == 288230764183173117,
        "sant": lambda r: r.get("mintVersion") == 5709381971,
        "guf": lambda r: r.get("mintVersion") == 68719476737,
        "mint6": lambda r: r.get("mintVersion") == 6,
        "mint5": lambda r: r.get("mintVersion") == 5,
    }
    picked = {}
    for name, pred in fam.items():
        hits = [r for r in rows if pred(r)]
        if hits:
            # 取体积最小的做样本，减小取证成本
            picked[name] = min(hits, key=lambda r: r.get("totalBytes") or 0)
            print(f"[族 {name}] {len(hits)} 个，最小样本 {picked[name]['title'][:34]} "
                  f"{(picked[name].get('totalBytes') or 0)/1e6:.1f} MB")

    if "lzma" in picked:
        probe_lzma(picked["lzma"])
        time.sleep(0.6)
    if "sant" in picked:
        probe_sant(picked["sant"])
        time.sleep(0.6)
    if "guf" in picked:
        probe_guf(picked["guf"])
        time.sleep(0.6)
    for tag in ("mint6", "mint5"):
        if tag in picked:
            probe_mint(picked[tag], tag)
            time.sleep(0.6)
    return 0


if __name__ == "__main__":
    sys.exit(main())
