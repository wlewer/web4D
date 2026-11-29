#!/usr/bin/env python
"""Gracia store 公开作品 · 4DGS 可获取性盘点（只读取证，不批量下载）

链路（2026-11-29 实测，全部无需登录）：
  1. GET market.gracia.ai/api/v1/tags/content?section=DEMO_SCENES&page=N&size=20   → 作品清单
  2. GET market.gracia.ai/api/v1/content/<contentId>                              → 详情（isDynamic / contentParts[].streamingId / 体积）
  3. GET market.gracia.ai/api/v1/collection/content/<contentId>/download          → viewToken（JWT，约 20 分钟）
  4. GET market.gracia.ai/api/v1/streaming/content/<streamingId>  + X-VIEW-TOKEN  → metadata（fileType/renderer）
  5. GET .../streaming/content/<streamingId>/chunks?indexes=0     + X-VIEW-TOKEN  → 签名分片 URL
  6. GET streaming-storage.gracia.ai/...  Range: bytes=0-63                        → 分片头 4 字节

本脚本只做 1–6 的「一次性探测」，每个作品最多取 1 个分片的 64 字节，
产出 `verify/out/gracia-store/inventory.json` 与 markdown 表格，用于分类决策。
"""
from __future__ import annotations

import json
import sys
import time
import urllib.request
import urllib.error
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "verify" / "out" / "gracia-store"
OUT.mkdir(parents=True, exist_ok=True)

MARKET = "https://market.gracia.ai"
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36"


def _get(url: str, headers: dict[str, str] | None = None, rng: str | None = None, timeout: int = 30):
    h = {"User-Agent": UA, "Accept": "application/json, */*", "Referer": "https://gracia.ai/"}
    if headers:
        h.update(headers)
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
    items: list[dict] = []
    for page in range(0, 6):
        st, _h, body = _get(f"{MARKET}/api/v1/tags/content?section=DEMO_SCENES&excludeHeroSection=false&page={page}&size=20")
        if st != 200:
            print(f"  page={page} HTTP {st}")
            break
        j = json.loads(body)
        got = j.get("contents") or []
        if not got:
            break
        items += got
        total = j.get("total")
        print(f"  page={page} +{len(got)} / total={total}")
        if len(items) >= (total or 0):
            break
        time.sleep(0.8)
    # 去重保序
    seen, out = set(), []
    for it in items:
        if it["id"] in seen:
            continue
        seen.add(it["id"])
        out.append(it)
    return out


def probe(item: dict, deep: bool) -> dict:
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
    row.update(
        isDynamic=d.get("isDynamic"),
        price=d.get("price"),
        priceCategory=d.get("priceCategory"),
        isHqStreaming=d.get("isHqStreaming"),
        totalBytes=d.get("totalFileSizeInBytes"),
        parts=[(p.get("streamingId"), p.get("isHqStreaming"), p.get("streamingPreparationStatus")) for p in (d.get("contentParts") or [])],
        platforms=d.get("platforms"),
        type=d.get("type"),
    )
    sid = row["parts"][0][0] if row["parts"] else None
    row["streamingId"] = sid
    if not (deep and sid):
        return row

    # viewToken
    st, _h, body = _get(f"{MARKET}/api/v1/collection/content/{cid}/download?hqStreamingScenes=false")
    row["token_status"] = st
    token = None
    if st == 200:
        try:
            lst = json.loads(body).get("list") or []
            pos = next((x for x in lst if x.get("streamingId") == sid), lst[0] if lst else None)
            token = pos.get("viewToken") if pos else None
        except Exception:  # noqa: BLE001
            pass
    row["hasToken"] = bool(token)
    if not token:
        return row

    hdr = {"X-VIEW-TOKEN": token}
    st, _h, body = _get(f"{MARKET}/api/v1/streaming/content/{sid}", hdr)
    row["meta_status"] = st
    if st == 200:
        try:
            m = json.loads(body)
            row["fileType"] = (m.get("fileType") or {}).get("type"), (m.get("fileType") or {}).get("version")
            row["renderer"] = (m.get("renderer") or {}).get("type"), (m.get("renderer") or {}).get("version")
            row["metaName"] = m.get("name")
            row["withAudio"] = m.get("withAudio")
        except Exception:  # noqa: BLE001
            row["meta_raw"] = body[:180].decode("utf-8", "replace")
    # 分片 0
    st, _h, body = _get(f"{MARKET}/api/v1/streaming/content/{sid}/chunks?indexes=0", hdr)
    row["chunk_status"] = st
    if st == 200:
        try:
            urls = json.loads(body)
            u = urls[0] if isinstance(urls, list) else (urls.get("links") or [None])[0]
            row["chunk0_url_ok"] = bool(u)
            if u:
                st2, h2, b2 = _get(u, rng="bytes=0-63")
                row["chunk0_fetch"] = st2
                row["chunk0_magic"] = b2[:4].decode("latin1") if len(b2) >= 4 else None
                row["chunk0_total"] = h2.get("Content-Range")
        except Exception:  # noqa: BLE001
            row["chunk_raw"] = body[:180].decode("utf-8", "replace")
    return row


def main() -> int:
    deep = "--deep" in sys.argv
    limit = None
    for a in sys.argv[1:]:
        if a.startswith("--limit="):
            limit = int(a.split("=")[1])
    print(f"[1/2] 拉取公开作品清单（deep={deep} limit={limit}）")
    items = list_contents()
    print(f"  合计 {len(items)} 个作品")
    if limit:
        items = items[:limit]

    rows = []
    for i, it in enumerate(items, 1):
        r = probe(it, deep)
        rows.append(r)
        flag = "✓" if r.get("chunk0_magic") else ("·" if r.get("hasToken") else "×")
        print(f"  [{i:2d}/{len(items)}] {flag} {str(r.get('title'))[:34]:36s} dyn={r.get('isDynamic')} "
              f"{'%.1fMB' % (r['totalBytes']/1e6) if r.get('totalBytes') else '-'} "
              f"ft={r.get('fileType')} m0={r.get('chunk0_magic')}")
        time.sleep(0.6 if not deep else 1.0)

    (OUT / "inventory.json").write_text(json.dumps(rows, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\n[2/2] 写入 {OUT / 'inventory.json'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
