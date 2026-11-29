#!/usr/bin/env python
"""Gracia store 公开作品 · 4DGS 可获取性盘点 v2（只读取证，不批量下载）

2026-11-29 实测到的真实链路（全部无需登录）：

  1. GET market.gracia.ai/api/v1/tags/content?section=DEMO_SCENES&page=N&size=20
       → 公开作品清单（41 项：title / id / tags / studio / mainTag）
  2. GET market.gracia.ai/api/v1/content/<contentId>
       → 详情：isDynamic / contentParts[].{type,streamingId,metadata.name,fileSizeInBytes}
  3. GET market.gracia.ai/api/v1/collection/content/<contentId>/download
       → **直链**：cdn-gscene.gracia.ai/scene/.../<name>_streaming_clean.mint?token=..&expires=..
         （整份 .mint 单文件，签名约 20 分钟；`?hqStreamingScenes=true` 对无 HQ 版的作品直接 405）
  4. HEAD/Range 0-63 → 206 + x-goog-stored-content-length 即真实字节数

本脚本对每个作品只取 64 字节头部，用于（a）确认可下载（b）读 mint 头版本号。
"""
from __future__ import annotations

import json
import struct
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "verify" / "out" / "gracia-store"
OUT.mkdir(parents=True, exist_ok=True)

MARKET = "https://market.gracia.ai"
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36"


def _get(url: str, rng: str | None = None, timeout: int = 30):
    h = {"User-Agent": UA, "Accept": "*/*", "Referer": "https://gracia.ai/"}
    if rng:
        h["Range"] = rng
    req = urllib.request.Request(url, headers=h)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, dict(r.headers), r.read()
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers), e.read()[:2000]
    except Exception as e:  # noqa: BLE001
        return -1, {}, str(e).encode()


def list_contents() -> list[dict]:
    items, total = [], None
    for page in range(0, 8):
        st, _h, body = _get(f"{MARKET}/api/v1/tags/content?section=DEMO_SCENES&excludeHeroSection=false&page={page}&size=20")
        if st != 200:
            print(f"  page={page} HTTP {st}")
            break
        j = json.loads(body)
        got = j.get("contents") or []
        total = j.get("total", total)
        if not got:
            break
        items += got
        if total and len(items) >= total:
            break
        time.sleep(0.7)
    seen, out = set(), []
    for it in items:
        if it["id"] in seen:
            continue
        seen.add(it["id"])
        out.append(it)
    return out


def probe(item: dict) -> dict:
    cid = item["id"]
    row = {
        "id": cid,
        "title": item.get("title"),
        "studio": (item.get("studio") or "").replace("<a href=", "").replace("</a>", ""),
        "tags": [t.get("name") for t in (item.get("tags") or [])],
        "mainTag": (item.get("mainTag") or {}).get("name"),
    }
    st, _h, body = _get(f"{MARKET}/api/v1/content/{cid}")
    row["detail_status"] = st
    if st != 200:
        return row
    d = json.loads(body)
    parts = d.get("contentParts") or []
    row.update(
        isDynamic=d.get("isDynamic"),
        priceCategory=d.get("priceCategory"),
        isHqStreaming=d.get("isHqStreaming"),
        totalBytes=d.get("totalFileSizeInBytes"),
        nParts=len(parts),
        platforms=d.get("platforms"),
        is2DViewerEnabled=d.get("is2DViewerEnabled"),
    )
    p0 = parts[0] if parts else {}
    row["partType"] = p0.get("type")
    row["streamingId"] = p0.get("streamingId")
    row["partStatus"] = p0.get("streamingPreparationStatus")
    row["mintName"] = ((p0.get("metadata") or {}).get("name"))
    row["withAudio"] = ((p0.get("metadata") or {}).get("withAudio"))
    row["trial"] = p0.get("isTrial")

    # 直链
    st, _h, body = _get(f"{MARKET}/api/v1/collection/content/{cid}/download")
    row["dl_status"] = st
    link = None
    if st == 200:
        try:
            lst = json.loads(body).get("list") or []
            if lst:
                link = lst[0].get("link")
                row["viewToken"] = bool(lst[0].get("viewToken"))
        except Exception:  # noqa: BLE001
            row["dl_raw"] = body[:160].decode("utf-8", "replace")
    else:
        try:
            row["dl_err"] = json.loads(body).get("message") or body[:120].decode("utf-8", "replace")
        except Exception:  # noqa: BLE001
            row["dl_err"] = body[:120].decode("utf-8", "replace")
    row["hasLink"] = bool(link)
    if not link:
        return row

    row["linkHost"] = link.split("/")[2]
    st, h, b = _get(link, rng="bytes=0-63")
    row["range_status"] = st
    cr = h.get("Content-Range") or h.get("x-goog-stored-content-length")
    row["cdnBytes"] = h.get("x-goog-stored-content-length")
    row["contentRange"] = cr
    if st == 206 and len(b) >= 32:
        u64 = struct.unpack("<4Q", b[:32])
        row["mint_u64"] = list(u64)
        row["mintVersion"] = u64[0]
    return row


def fmt_bytes(n) -> str:
    if not n:
        return "-"
    try:
        n = int(n)
    except Exception:  # noqa: BLE001
        return "-"
    return f"{n/1e6:.0f} MB" if n < 1e9 else f"{n/1e9:.2f} GB"


def main() -> int:
    print("[1/3] 拉取公开作品清单")
    items = list_contents()
    print(f"  合计 {len(items)} 个作品")

    rows = []
    for i, it in enumerate(items, 1):
        r = probe(it)
        rows.append(r)
        flag = "✓" if r.get("range_status") == 206 else ("▲" if r.get("hasLink") else "×")
        print(f"  [{i:2d}/{len(items)}] {flag} {str(r.get('title'))[:30]:32s} "
              f"{r.get('partType') or '-':8s} {fmt_bytes(r.get('totalBytes')):>9s} "
              f"v{r.get('mintVersion')} {r.get('dl_err') or ''}")
        time.sleep(0.6)

    (OUT / "inventory-v2.json").write_text(json.dumps(rows, ensure_ascii=False, indent=2), encoding="utf-8")

    ok = [r for r in rows if r.get("range_status") == 206]
    print(f"\n[3/3] 可直下（206）={len(ok)} / 总 {len(rows)}；"
          f"合计 {sum(int(r.get('totalBytes') or 0) for r in ok)/1e9:.1f} GB")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
