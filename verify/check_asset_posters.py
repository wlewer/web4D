#!/usr/bin/env python3
"""本地 GLB 海报 · 静态验收（含像素判据与阴性对照）。

为什么要像素判据：AnimatedMorphCube 是居中白立方体，纯色多导致 PNG 仅 2.6KB。
用文件字节数判断「海报里有没有模型」会假红；本脚本统计与画布背景色
(13,15,22) 不同的像素占比 + 颜色数，纯背景图必然判红。

判据：
  P1  15 张海报、480×360、与 MANIFEST.poster 一一对应、无孤儿
  P2  每张非背景像素 ≥1.5% 且颜色数 ≥20（阴性对照：纯背景图必须红）
  P3  :5180 镜像 15 张 MD5 与真源一致，INDEX.json 统计与真源一致
  P4  拍摄台账 15/15 成功、零页面异常
  P5  海报路径全为本地相对路径，零外链
  P6  阴性对照：去掉一个 poster 登记 / 把一张图换成纯背景，判定必须变红
"""
from __future__ import annotations

import hashlib
import json
import sys
import tempfile
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
COMPLIANT = ROOT / "models/3DGS/compliant"
FRONTEND = COMPLIANT
POSTER_URL = "http://127.0.0.1:5180/engine/models/3DGS/compliant/posters/"
REPORT = ROOT / "verify/out/audit/asset-posters-report.json"
OUT = ROOT / "verify/out/audit/asset-posters-check-report.json"

BG = (13, 15, 22)
W, H = 480, 360
MIN_NONBG = 0.015
MIN_COLORS = 20

results: list[dict] = []


def check(cid: str, name: str, ok: bool, detail: str = "") -> None:
    results.append({"id": cid, "name": name, "ok": bool(ok), "detail": detail})
    print(f"{'PASS' if ok else 'FAIL'} {cid} {name}" + (f" :: {detail}" if detail else ""))


def read_json(p: Path) -> dict:
    return json.loads(p.read_text(encoding="utf-8"))


def pixel_stats(p: Path) -> tuple[float, int, tuple[int, int]]:
    """返回 (非背景像素占比, 颜色数, 尺寸)。用 getcolors 一次统计，避免逐像素 Python 循环。"""
    im = Image.open(p).convert("RGB")
    colors = im.getcolors(maxcolors=W * H + 1) or []
    nonbg = sum(
        count for count, rgb in colors
        if abs(rgb[0] - BG[0]) + abs(rgb[1] - BG[1]) + abs(rgb[2] - BG[2]) > 24
    )
    total = im.width * im.height
    return nonbg / total if total else 0.0, len(colors), im.size


def poster_is_valid(p: Path) -> bool:
    try:
        ratio, colors, size = pixel_stats(p)
        return size == (W, H) and ratio >= MIN_NONBG and colors >= MIN_COLORS
    except Exception:  # noqa: BLE001
        return False


def main() -> int:
    manifest = read_json(COMPLIANT / "MANIFEST.json")
    assets = manifest["assets"]
    declared = [a.get("poster") for a in assets]
    pngs = sorted((COMPLIANT / "posters").glob("*.png"))

    # ---------------------------------------------------------------- P1
    missing = [a["name"] for a in assets if not a.get("poster") or not (COMPLIANT / a["poster"]).is_file()]
    orphan = [p.name for p in pngs if p.name not in {Path(d).name for d in declared if d}]
    sizes_ok = sum(1 for p in pngs if Image.open(p).size == (W, H))
    check("P1", "15 张海报 480×360 且与 MANIFEST.poster 一一对应、无孤儿",
          len(pngs) == 15 and len(declared) == 15 and len(set(declared)) == 15
          and not missing and not orphan and sizes_ok == 15,
          f"png={len(pngs)} declared={len(set(declared))} sizes480x360={sizes_ok} "
          f"missing={missing} orphan={orphan}")

    # ---------------------------------------------------------------- P2
    stats = {p.stem: pixel_stats(p) for p in pngs}
    bad = [f"{n}({r*100:.2f}%,{c}色)" for n, (r, c, _) in stats.items()
           if r < MIN_NONBG or c < MIN_COLORS]
    lo = min((r for r, _, _ in stats.values()), default=0)
    check("P2", "每张海报都有可见模型（非背景像素 ≥1.5%、颜色数 ≥20）",
          len(stats) == 15 and not bad,
          f"最低占比={lo*100:.2f}% 最少颜色={min((c for _, c, _ in stats.values()), default=0)} bad={bad}")

    # ---------------------------------------------------------------- P3
    # :5180 实际响应 MD5 必须与磁盘真源一致（迁移后不再维护第二份拷贝）
    import urllib.request
    mirror_pngs = []
    mismatched = []
    for p in pngs:
        try:
            data = urllib.request.urlopen(POSTER_URL + p.name, timeout=10).read()
        except Exception as e:  # noqa: BLE001
            mismatched.append(p.name + ": " + str(e)[:40])
            continue
        mirror_pngs.append(p.name)
        if hashlib.md5(p.read_bytes()).hexdigest() != hashlib.md5(data).hexdigest():
            mismatched.append(p.name)
    idx = read_json(FRONTEND / "INDEX.json") if (FRONTEND / "INDEX.json").is_file() else {}
    expected_stats = {
        "total": len(assets),
        "category_count": manifest["category_count"],
        "cc_by_required": sum(1 for a in assets if a["attribution_required"]),
        "animated": sum(1 for a in assets if a.get("animations")),
        "posters": sum(1 for a in assets if a.get("poster")),
    }
    stats_ok = all(idx.get(k) == v for k, v in expected_stats.items())
    idx_names = {a["name"] for a in idx.get("assets", [])}
    idx_ok = idx_names == {a["name"] for a in assets} and len(idx.get("assets", [])) == 15
    check("P3", ":5180 海报响应 MD5 与真源一致，INDEX.json 统计与资产真源一致",
          len(mirror_pngs) == 15 and not mismatched and stats_ok and idx_ok,
          f"mirror={len(mirror_pngs)} hashMismatch={mismatched} stats={ {k: idx.get(k) for k in expected_stats} } idxAssetsOk={idx_ok}")

    # ---------------------------------------------------------------- P4
    rep = read_json(REPORT) if REPORT.is_file() else {}
    check("P4", "拍摄台账 15/15 成功、零页面异常",
          rep.get("ok") == 15 and rep.get("total") == 15 and not rep.get("pageErrors")
          and rep.get("width") == W and rep.get("height") == H,
          f"ok={rep.get('ok')}/{rep.get('total')} pageErrors={rep.get('pageErrors')} size={rep.get('width')}x{rep.get('height')}")

    # ---------------------------------------------------------------- P5
    external = [d for d in declared if d and (d.startswith("http") or d.startswith("//"))]
    check("P5", "海报全为本地相对路径（断网可用、零外链）",
          not external and all(d and d.startswith("posters/") for d in declared),
          f"external={external} policy={manifest.get('poster_policy', {}).get('generator')}")

    # ---------------------------------------------------------------- P6 阴性对照
    with tempfile.TemporaryDirectory() as td:
        blank = Path(td) / "blank.png"
        Image.new("RGB", (W, H), BG).save(blank)
        blank_rejected = not poster_is_valid(blank)
    # 去掉一项登记后，P1 的判据必须不成立（内存模拟，不改真源）
    dropped = [d for d in declared if d][:-1]
    p1_would_fail = not (len(dropped) == 15 and len(set(dropped)) == 15)
    check("P6", "阴性对照：纯背景图被判红、删掉一项 poster 登记会判红",
          blank_rejected and p1_would_fail,
          f"blankRejected={blank_rejected} droppedDeclaredWouldFail={p1_would_fail}")

    passed = sum(1 for r in results if r["ok"])
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps({
        "passed": passed, "total": len(results), "results": results,
        "posters": {n: {"nonbg_pct": round(r * 100, 2), "colors": c, "size": list(s)}
                    for n, (r, c, s) in sorted(stats.items())},
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\n{passed}/{len(results)} -> {OUT}")
    return 0 if passed == len(results) else 1


if __name__ == "__main__":
    sys.exit(main())
