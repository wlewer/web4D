#!/usr/bin/env python
"""把「按 KO 基准筛出的 needed 作品」注册到 mint-assets.json 并补海报（幂等）。

数据来源（全部来自官方公开 detail API，无需 view-token）：
  - initialSpawn → contentParts[0].metadata.initialSpawn（摆位，人物可见的关键）
  - 海报        → previews[0].previewLink
  - 体积        → totalFileSizeInBytes

诚实边界：
  - 只登记筛选脚本 select_gracia_needed.py 判定的作品（V6+DYNAMIC+2D+FREE+≤512MB+未登记）。
  - audio 保守标 false：整包 mint 的音频内嵌与否无法从 detail 探测，不假装有原声。
  - mint 文件本身由 tools/gracia_fetch.py 分片下载；本脚本只登记 + 下海报，
    文件未落地时 catalog 会标 available=False，不误导为可点开。

用法：python gracia-local/tools/sync_needed_mint.py [--limit N]
  --limit N  只登记前 N 件（按体积升序），默认全部。
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MINT_DIR = ROOT / "gracia-local" / "mint"
REGISTRY = ROOT / "gracia-local" / "mint-assets.json"
SELECTOR = ROOT / "verify" / "select_gracia_needed.py"
H = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0",
     "Referer": "https://gracia.ai/", "Accept": "*/*"}

# 用户从 store/projects?page=2 逐个点进去指定的作品，页面实测有 Stream in 2D + Play。
# 走与自动筛选同一条 detail 数据链路，仅体积超阈值时用它显式加入。
PINNED = [
    ("9a823a69-d1c5-420a-84d2-be644e3920b0", "Il Pizzaiolo", "il-pizzaiolo"),
]

NAME_ZH = {
    "Il Pizzaiolo": "披萨师 · Il Pizzaiolo",
    "The Swing": "秋千 · The Swing",
    "Aim High": "高跃 · Aim High",
    "Day-One Fans": "首批粉丝 · Day-One Fans",
    "In the Middle of the Party": "派对中央",
    "Juggler — 17-iPhone rig capture": "杂耍 · 17机位采集",
    "Make a Wish": "许愿 · Make a Wish",
    "Awesome Velocity": "极速 · Awesome Velocity",
    "Checking Joints": "关节检查",
    "Shake it till you make it": "尽情舞动",
}


def detail(cid: str) -> dict:
    req = urllib.request.Request(f"https://market.gracia.ai/api/v1/content/{cid}", headers=H)
    return json.loads(urllib.request.urlopen(req, timeout=30).read())


def download_poster(url: str, target: Path) -> bool:
    if target.exists() and target.stat().st_size > 1000:
        return True
    try:
        req = urllib.request.Request(url, headers=H)
        data = urllib.request.urlopen(req, timeout=45).read()
        target.write_bytes(data)
        return len(data) > 1000
    except Exception as e:
        print(f"    [poster ERR] {type(e).__name__} {str(e)[:80]}")
        return False


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--pinned", action="store_true", help="纳入用户从页面点进去指定的作品（超体积阈值的例外）")
    args = ap.parse_args()

    raw = subprocess.check_output([sys.executable, str(SELECTOR), "--json"], text=True)
    candidates = json.loads(raw)
    if args.pinned:
        known = {c["id"] for c in candidates}
        for cid, title, slug in PINNED:
            if cid not in known:
                candidates.append({"id": cid, "title": title, "slug": slug,
                                   "totalBytes": 0, "studio": "Radiant Images"})
    if args.limit:
        candidates = candidates[:args.limit]
    if not candidates:
        print("没有待登记作品")
        return 0

    reg = json.loads(REGISTRY.read_text(encoding="utf-8"))
    existing = {a["contentId"] for a in reg}
    MINT_DIR.mkdir(parents=True, exist_ok=True)
    added = 0
    for x in candidates:
        cid = x["id"]
        if cid in existing:
            print(f"[skip] 已登记：{x['title']}")
            continue
        print(f"[get] {x['title']}  {x['totalBytes']/1e6:.1f} MB")
        try:
            d = detail(cid)
        except Exception as e:
            print(f"  [detail ERR] {type(e).__name__} {str(e)[:100]}")
            continue
        cp = (d.get("contentParts") or [{}])[0]
        md = cp.get("metadata") or {}
        spawn = md.get("initialSpawn") or {}
        prev = (d.get("previews") or [{}])[0]
        poster_url = prev.get("previewLink") or ""
        ext = ".webp" if ".webp" in poster_url.lower() else ".avif" if ".avif" in poster_url.lower() else ".jpg"
        slug = x.get("slug") or x["title"].split("—")[0].split(" by ")[0].strip().lower()
        slug = "".join(c if c.isalnum() else "-" for c in slug).strip("-")
        poster_ok = download_poster(poster_url, MINT_DIR / f"{slug}{ext}")
        entry = {
            "id": slug,
            "title": NAME_ZH.get(x["title"], x["title"]),
            "contentId": cid,
            "file": f"mint/{slug}.mint",
            "bytes": int(d.get("totalFileSizeInBytes") or x["totalBytes"]),
            "initialTransform": {
                "scale": spawn.get("scale") or {"x": 1, "y": 1, "z": 1},
                "translation": spawn.get("translation") or {"x": 0, "y": 0, "z": 0},
                "rotation": spawn.get("rotation") or {"x": 0, "y": 0, "z": 0, "w": 1},
            },
            "audio": False,
            "note": f"{x.get('studio') or 'Gracia 官方'} 采集 · 整包 mint 可旋转+拖时间轴 · 音频内嵌与否官方未标，不假装有原声",
            "selected_by": "KO 基准 V6+DYNAMIC+2D+≤512MB",
        }
        reg.append(entry)
        existing.add(cid)
        added += 1
        print(f"  [ok] 登记 {entry['id']}  transform={'齐' if spawn else '默认'}  海报={'ok' if poster_ok else '缺'}")

    REGISTRY.write_text(json.dumps(reg, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"\n新增 {added} 件，清单共 {len(reg)} 件")
    return 0


if __name__ == "__main__":
    sys.exit(main())
