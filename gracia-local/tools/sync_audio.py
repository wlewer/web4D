#!/usr/bin/env python
"""补下 Gracia 本地 demo 的官方原声音频（幂等）。

背景：metadata.json 里的 audioFileLink 已被 fetch_all_demos.py 改写成相对路径，
原始签名链接丢失；但带 X-VIEW-TOKEN 调 streaming/content/<sid> 可拿回完整 metadata。

诚实原则：
  - audioFileLink=None 的作品（Singer / Juggler）官方就没有音频，不伪造、不静音冒充。
  - 只下载 metadata 明确给出链接且本地尚未存在的音频。
  - 签名链接会过期，每次重跑都重新向服务端取。

用法：python gracia-local/tools/sync_audio.py [--force]
"""
from __future__ import annotations

import argparse
import json
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
STREAM = ROOT / "stream"
TOKEN_FILE = Path(__file__).resolve().parent / "view_token.txt"
MARKET = "https://market.gracia.ai"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--force", action="store_true", help="已存在的音频也重新下载")
    args = ap.parse_args()

    if not TOKEN_FILE.exists():
        print(f"[FAIL] 缺少 {TOKEN_FILE}", file=sys.stderr)
        return 1
    tok = TOKEN_FILE.read_text(encoding="utf-8").strip()
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0",
        "Referer": "https://gracia.ai/",
        "X-VIEW-TOKEN": tok,
        "Accept": "*/*",
    }

    total = 0
    for meta_path in sorted(STREAM.glob("*/metadata.json")):
        sid = meta_path.parent.name
        target = meta_path.parent / "audio.wav"
        label = json.loads(meta_path.read_text(encoding="utf-8")).get("metadata", {}).get("name", sid)[:36]

        if target.exists() and target.stat().st_size > 0 and not args.force:
            print(f"[skip] {sid[:8]} 已有 audio.wav ({target.stat().st_size:,} B)")
            continue

        try:
            req = urllib.request.Request(f"{MARKET}/api/v1/streaming/content/{sid}", headers=headers)
            j = json.loads(urllib.request.urlopen(req, timeout=30).read())
        except Exception as e:
            print(f"[FAIL] {sid[:8]} metadata: {e}")
            continue

        link = j.get("audioFileLink")
        if not link:
            print(f"[none] {sid[:8]} {label} 官方无音频（audioFileLink=None），不伪造")
            continue

        try:
            req = urllib.request.Request(link, headers=headers)
            with urllib.request.urlopen(req, timeout=90) as r, open(target, "wb") as f:
                n = 0
                while True:
                    b = r.read(1024 * 1024)
                    if not b:
                        break
                    f.write(b)
                    n += len(b)
            total += n
            print(f"[ok]   {sid[:8]} {label} audio.wav {n:,} B")
        except Exception as e:
            print(f"[FAIL] {sid[:8]} audio 下载: {e}")
            if target.exists() and target.stat().st_size == 0:
                target.unlink()

    print(f"\n合计新增 {total:,} B")
    return 0


if __name__ == "__main__":
    sys.exit(main())
