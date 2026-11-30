#!/usr/bin/env python
"""Gracia store 单文件下载器（Range 分片 + .part 断点续传 + 长度校验）

用法：
  python tools/gracia_fetch.py <contentId> <输出目录> [--name 自定义文件名]

流程：detail → /download 拿签名直链（约 20 分钟有效）→ Range 4MiB 分片顺序拉取
      → 落 <name>.part → 校验总字节 → 改名。

为什么必须分片：慢链路下单次 read() 超时会丢弃全部已收字节（本项目在 8MB 文件上
空转过 9 分钟）。分片 + 续传后中断只丢最后一片。

合规：仅取 store 上 priceCategory=FREE 的公开作品，做本机技术研究，
      不再分发、不商用。签名 URL 会过期，脚本每次续传前重新签一次。
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

MARKET = "https://market.gracia.ai"
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36"
CHUNK = 4 * 1024 * 1024


def _req(url: str, rng: str | None = None, timeout: int = 60):
    h = {"User-Agent": UA, "Referer": "https://gracia.ai/", "Accept": "*/*"}
    if rng:
        h["Range"] = rng
    return urllib.request.Request(url, headers=h)


def detail(cid: str) -> dict:
    with urllib.request.urlopen(_req(f"{MARKET}/api/v1/content/{cid}"), timeout=30) as r:
        return json.loads(r.read())


def fresh_link(cid: str) -> tuple[str, int]:
    """返回 (直链, 声明字节数)。签名约 20 分钟有效，续传前重签。"""
    with urllib.request.urlopen(_req(f"{MARKET}/api/v1/collection/content/{cid}/download"), timeout=30) as r:
        j = json.loads(r.read())
    lst = j.get("list") or []
    if not lst or not lst[0].get("link"):
        raise SystemExit(f"没有拿到直链：{json.dumps(j)[:300]}")
    link = lst[0]["link"]
    # 声明的总字节数用 detail 更稳（link 里没有长度）
    total = int(detail(cid).get("totalFileSizeInBytes") or 0)
    return link, total


def cdn_actual_length(link: str) -> int:
    """从 CDN 的 Content-Range 读真实长度。detail 的 totalFileSizeInBytes 可能虚高
    （实测 Aim High 声明 175,429,203，CDN 实际 174,883,312，差 545,891 B），
    按错误声明等最后一片会永远 416。"""
    try:
        with urllib.request.urlopen(_req(link, "bytes=0-63"), timeout=60) as r:
            cr = r.headers.get("Content-Range") or ""  # bytes 0-63/174883312
            if "/" in cr:
                return int(cr.rsplit("/", 1)[1])
    except Exception:
        pass
    return 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("content_id")
    ap.add_argument("outdir")
    ap.add_argument("--name", default=None)
    a = ap.parse_args()

    d = detail(a.content_id)
    if d.get("priceCategory") != "FREE":
        raise SystemExit(f"该作品非 FREE（priceCategory={d.get('priceCategory')}），脚本不处理")
    parts = d.get("contentParts") or []
    mint = ((parts[0].get("metadata") or {}).get("name")) if parts else None
    total = int(d.get("totalFileSizeInBytes") or 0)
    name = a.name or (mint or f"{a.content_id}.bin")
    outdir = Path(a.outdir)
    outdir.mkdir(parents=True, exist_ok=True)
    final = outdir / name
    part = outdir / (name + ".part")

    if final.exists() and final.stat().st_size == total:
        print(f"[skip] 已完整：{final}  {total/1e6:.1f} MB")
        return 0

    have = part.stat().st_size if part.exists() else 0
    print(f"[get] {d.get('title')}  {total/1e6:.1f} MB  已有 {have/1e6:.1f} MB")

    link, _ = fresh_link(a.content_id)
    # 以 CDN 真值为准：detail 的声明长度可能虚高，按声明等末片会永远 416。
    actual = cdn_actual_length(link)
    if actual and 0 < actual < total:
        print(f"[note] detail 声明 {total:,} B，CDN 实际 {actual:,} B（差 {total-actual:,} B）；按 CDN 真值下载")
        total = actual
        if final.exists() and final.stat().st_size == total:
            print(f"[skip] 已完整：{final}  {total/1e6:.1f} MB")
            return 0
    t0 = time.time()
    with open(part, "ab") as f:
        while have < total:
            end = min(have + CHUNK - 1, total - 1)
            ok = False
            for attempt in range(4):
                try:
                    with urllib.request.urlopen(_req(link, f"bytes={have}-{end}"), timeout=120) as r:
                        buf = r.read()
                    if not buf:
                        raise IOError("空响应")
                    f.write(buf)
                    f.flush()
                    have += len(buf)
                    ok = True
                    break
                except urllib.error.HTTPError as e:
                    # 403 多为签名过期 → 重签后重试
                    if e.code in (401, 403):
                        link, _ = fresh_link(a.content_id)
                    time.sleep(1.5 * (attempt + 1))
                except Exception as e:  # noqa: BLE001
                    print(f"  重试 {attempt+1}: {type(e).__name__} {e}")
                    time.sleep(2.0 * (attempt + 1))
            if not ok:
                # 连续 416 = 已到 CDN 实际末尾。核对真实长度：若已收满真值，接受为完整。
                actual = cdn_actual_length(link)
                if actual and have == actual and actual < total:
                    print(f"[note] detail 声明 {total:,} B，CDN 实际 {actual:,} B（差 {total-actual:,} B）"
                          f"；已收满真值，按 CDN 落盘")
                    total = actual
                    break
                print(f"[fail] 卡在 {have} 字节，保留 .part 供续传")
                return 2
            pct = have / total * 100
            sp = have / max(time.time() - t0, 1e-6) / 1e6
            print(f"  {pct:5.1f}%  {have/1e6:7.1f}/{total/1e6:.1f} MB  {sp:5.2f} MB/s", flush=True)

    size = part.stat().st_size
    if size != total:
        print(f"[fail] 大小不符：{size} != {total}")
        return 3
    os.replace(part, final)
    print(f"[ok] {final}  {size/1e6:.1f} MB")
    return 0


if __name__ == "__main__":
    sys.exit(main())
