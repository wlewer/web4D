#!/usr/bin/env python
"""Gracia 商店资产接入本地播放器的验收（静态判据 + 阴性对照）。

锁住本轮结论：
  1. 三个指定作品的下载链路（直链可拿、Range 206、体积与官方一致）
  2. mint 清单含官方 initialTransform（人物可见的关键）
  3. 摆位修复：有 transform 时不再用 SPLAT_POS_DEFAULT=[0,-14,18]
  4. catalog 接入 + 已下载才 available + 海报扩展名探测
  5. 深链 ?mint=<id> 与下拉接入

用法：python verify/check_gracia_store_integration.py [--offline]
默认联网核对直链；--offline 只做本地静态判据。
"""
from __future__ import annotations

import argparse
import json
import sys
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MINT_JSON = ROOT / "gracia-local/mint-assets.json"
PLAYER = ROOT / "gracia-local/index.html"
CATALOG = ROOT / "backend/app/api/v1/asset_catalog.py"
ENTRY = ROOT / "frontend/vite/single-entry.ts"
SERVE = ROOT / "gracia-local/serve.cjs"
DL = ROOT / "verify/out/gracia-store/dl"

IDS = {
    "ko": ("bad37769-874b-4f8f-80d1-a2f287496126", 256_298_088),
    "on-the-court": ("1d22e9cf-f5ba-4c6f-adf3-532958693748", 5_108_202_640),
    "amy-may": ("9ee301ea-fcd4-4041-b82e-ee3c1c461352", 2_675_797_559),
}
UA = {"User-Agent": "Mozilla/5.0 Chrome/131.0", "Referer": "https://gracia.ai/", "Accept": "*/*"}

results: list[tuple[str, bool, str]] = []


def check(cid: str, ok: bool, msg: str) -> None:
    results.append((cid, ok, msg))
    print(f"[{'PASS' if ok else 'FAIL'}] {cid}  {msg}")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--offline", action="store_true")
    args = ap.parse_args()

    assets = json.loads(MINT_JSON.read_text(encoding="utf-8"))
    p = PLAYER.read_text(encoding="utf-8")
    cat = CATALOG.read_text(encoding="utf-8")
    entry = ENTRY.read_text(encoding="utf-8")
    serve = SERVE.read_text(encoding="utf-8")

    # --- 清单 ---
    check("S1 三个指定作品齐全", len(assets) == 3 and {a["id"] for a in assets} == set(IDS),
          f"{len(assets)} 个：{[a['id'] for a in assets]}")
    for a in assets:
        ok_tf = all(k in (a.get("initialTransform") or {}) for k in ("scale", "translation", "rotation"))
        check(f"S2.{a['id']} 官方机位", ok_tf, "scale/translation/rotation 齐全")

    # --- 摆位修复（关键：曾导致 KO 人物跑出画面） ---
    check("S3 新资产自动摆位", "(src.initialTransform.scale?.y || 1) * 5" in p,
          "有 transform 时按官方 scale×5 推高度，不走 SPLAT_POS_DEFAULT")
    check("S4 老 demo 摆位保留", "SPLAT_POS[src.label] ?? (src.initialTransform" in p,
          "老 5 个 demo 硬编码表不受影响")
    n3 = p.replace("SPLAT_POS[src.label] ?? (src.initialTransform\n            ? [0, (src.initialTransform.scale?.y || 1) * 5 - (src.initialTransform.translation?.y || 0), 0]\n            : SPLAT_POS_DEFAULT)",
                   "SPLAT_POS[src.label] ?? SPLAT_POS_DEFAULT")
    check("N1 摆位回退 → 必红", n3 != p, "阴性对照：删除自动摆位可被检出")

    # --- 接入链路 ---
    check("S5 播放器读 mint 清单", "fetch('/api/mint-assets')" in p, "下拉从接口加载")
    check("S6 fetch→File→sceneOpenLocal", "new File([blob]" in p and "mintFile" in p,
          "整包 mint 走原生 file 路径")
    check("S7 深链 ?mint=", "qs.get('mint')" in p and "mint-${mintId}" in p, "作品墙深链可直达")
    check("S8 5180 接口", 'p === "/api/mint-assets"' in entry, "single-entry 提供清单接口")
    check("S9 独立 serve 接口", "p === '/api/mint-assets'" in serve, "serve.cjs 同步提供")
    check("S10 catalog 接入", "def _store_mint" in cat and "+ _store_mint(bool(all))" in cat,
          "商店作品进入统一资产目录")
    check("S11 已下载才 available", "mint.exists() and mint.stat().st_size > 0" in cat,
          "未下载不误导为可点开")
    check("S12 海报扩展名探测", 'for ext in (".webp", ".avif", ".png", ".jpg")' in cat,
          "官方海报扩展名不统一")

    # --- 本地文件 ---
    ko = DL / "ko.mint"
    check("S13 KO 已下载", ko.exists() and ko.stat().st_size == IDS["ko"][1],
          f"{ko.stat().st_size:,} B" if ko.exists() else "缺失")
    for slug, ext in (("ko", ".webp"), ("on-the-court", ".avif"), ("amy-may", ".webp")):
        fp = ROOT / "gracia-local/mint" / f"{slug}{ext}"
        check(f"S14.{slug} 海报", fp.exists() and fp.stat().st_size > 1000,
              f"{fp.stat().st_size:,} B" if fp.exists() else "缺失")

    # --- 联网核对直链（可关） ---
    if not args.offline:
        for slug, (cid, size) in IDS.items():
            try:
                url = f"https://market.gracia.ai/api/v1/content/{cid}"
                j = json.loads(urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=25).read())
                dl = json.loads(urllib.request.urlopen(
                    urllib.request.Request(f"https://market.gracia.ai/api/v1/collection/content/{cid}/download",
                                           headers=UA), timeout=25).read())
                link = (dl.get("list") or [{}])[0].get("link")
                rng = 0
                if link:
                    req = urllib.request.Request(link, headers={**UA, "Range": "bytes=0-1023"})
                    rng = urllib.request.urlopen(req, timeout=25).status
                ok = j.get("totalFileSizeInBytes") == size and rng == 206 and bool(link)
                check(f"S15.{slug} 直链+Range", ok,
                      f"size={j.get('totalFileSizeInBytes')} range={rng}")
            except Exception as e:
                check(f"S15.{slug} 直链+Range", False, str(e)[:120])
    else:
        print("[SKIP] S15 联网直链核对（--offline）")

    passed = sum(1 for _, ok, _ in results if ok)
    total = len(results)
    print(f"\n=== gracia store integration: {passed}/{total} ===")
    if passed != total:
        for cid, ok, msg in results:
            if not ok:
                print(f"  FAIL {cid}: {msg}")
        return 1
    print("ALL PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
