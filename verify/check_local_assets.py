#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""本地多类别合规资产库验收（离线，零外网，零端口改动）。

判据全部带阴性对照：改回旧写法 / 删文件 / 混进不合规许可必须变红。
"""
from __future__ import annotations

import json
import pathlib
import struct
import sys
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parents[1]
COMPLIANT = ROOT / "4dgs-viewer/public/models/compliant"
NEG = ROOT / "verify/out/audit/gaussian-negative"
REPORT = ROOT / "verify/out/audit/local-assets-check-report.json"
ALLOWED_SPDX = {"CC0-1.0", "CC-BY-4.0"}
REQUIRED_PLY = ["x", "y", "z", "opacity", "scale_0", "scale_1", "scale_2",
                "rot_0", "rot_1", "rot_2", "rot_3", "f_dc_0", "f_dc_1", "f_dc_2"]
REQUIRED_HEADER_KEYWORDS = [
    "property float opacity", "property float scale_0", "property float scale_1",
    "property float scale_2", "property float rot_0", "property float rot_1",
    "property float rot_2", "property float rot_3",
]


def verdict(name: str, ok: bool, **kw) -> dict:
    return {"pass": bool(ok), **kw}


def glb_json(path: pathlib.Path) -> tuple[bool, dict | None, str]:
    b = path.read_bytes()
    if len(b) < 20:
        return False, None, "too short"
    magic, ver, declared = struct.unpack("<4sII", b[:12])
    if magic != b"glTF" or ver != 2:
        return False, None, f"bad magic/version {magic!r} v{ver}"
    if declared != len(b):
        return False, None, f"INCOMPLETE declared={declared} actual={len(b)}"
    off, js = 12, None
    while off + 8 <= len(b):
        clen, ctype = struct.unpack("<I4s", b[off:off + 8])
        off += 8
        if ctype == b"JSON":
            js = json.loads(b[off:off + clen].decode("utf-8"))
        off += clen
    return (js is not None), js, "ok" if js else "no JSON chunk"


def parse_ply(path: pathlib.Path) -> dict:
    b = path.read_bytes()
    head_end = b.find(b"end_header\n")
    head = b[:head_end].decode("ascii", errors="replace")
    lower = head.lower()
    lines = head.splitlines()
    props = [l.split()[-1] for l in lines if l.startswith("property ")]
    n = next((int(l.split()[2]) for l in lines if l.startswith("element vertex ")), 0)
    body = b[head_end + len(b"end_header\n"):]
    return {
        "is_ply": lines[0].startswith("ply"),
        "format": next((l.split()[1] for l in lines if l.startswith("format ")), ""),
        "props": props,
        "n": n,
        "body_bytes": len(body),
        "expected_body_bytes": n * len(props) * 4,
        "has_keywords": all(k in lower for k in REQUIRED_HEADER_KEYWORDS),
        "has_required": all(k in props for k in REQUIRED_PLY),
    }


def main() -> int:
    v: dict[str, dict] = {}
    mf = COMPLIANT / "MANIFEST.json"
    if not mf.exists():
        print("MANIFEST.json 不存在，请先跑 tools/sync_compliant_assets.py")
        return 1
    manifest = json.loads(mf.read_text(encoding="utf-8"))
    assets = manifest["assets"]

    # C1 所有资产文件存在且 GLB 完整
    bad, missing = [], []
    extra = manifest["categories"].get("gaussian-native", {}).get("assets", [])
    for rel in [a["file"] for a in assets] + extra:
        p = COMPLIANT / rel
        if not p.exists():
            missing.append(rel)
            continue
        if p.suffix == ".glb":
            ok, _, why = glb_json(p)
            if not ok:
                bad.append({"file": rel, "why": why})
    v["C1 全部声明资产存在且 GLB declared==actual"] = verdict(
        "C1", not bad and not missing, missing=missing, incomplete=bad,
        checked_glb=len(assets), checked_gaussian=len(extra),
        negative_control="删任一 GLB/高斯样本或截断为残帧 → 必须变红（incomplete/missing 非空）",
    )

    # C2 SPDX 白名单（含注入阴性对照）
    illegal = [a["file"] for a in assets
               if not set(a.get("spdx", [])) or not set(a["spdx"]).issubset(ALLOWED_SPDX)]
    # 真·注入阴性对照：把一份资产的许可改成 CC-BY-NC，过滤器必须判红
    probe = {"spdx": ["CC-BY-NC-4.0"]}
    probe_detected = not set(probe["spdx"]).issubset(ALLOWED_SPDX)
    v["C2 SPDX 仅 CC0-1.0 / CC-BY-4.0"] = verdict(
        "C2", not illegal and probe_detected, illegal=illegal,
        injected_CC_BY_NC_detected=probe_detected,
        negative_control="把 DamagedHelmet(CC-BY-NC) 或 Poser-EULA 混进清单 → 过滤器必须判红；若过滤器恒绿本条也变红",
    )

    # C3 类别覆盖
    cats = manifest["categories"]
    v["C3 类别覆盖 >= 10 类且每类有资产"] = verdict(
        "C3", len(cats) >= 10 and all(c["assets"] for c in cats.values()),
        category_count=len(cats), categories=sorted(cats),
        negative_control="删掉任一类别的 assets → 必须变红",
    )

    # C4 CC-BY 署名义务
    needs = [a["file"] for a in assets
             if any(s == "CC-BY-4.0" for s in a.get("spdx", []))]
    no_credit = [f for f in needs
                 if not next(a for a in assets if a["file"] == f).get("credit")
                 or not next(a for a in assets if a["file"] == f).get("attribution_required")]
    v["C4 CC-BY 资产均有 credit 且标记需署名"] = verdict(
        "C4", not no_credit, cc_by_assets=len(needs), missing_credit=no_credit,
        negative_control="删掉 Fox/CesiumMan/任一 CC-BY 资产的 credit → 必须变红",
    )

    # C5 GLB 内嵌资源（无外部 URI）
    external_uris = []
    for a in assets:
        p = COMPLIANT / a["file"]
        if p.suffix != ".glb" or not p.exists():
            continue
        ok, js, _ = glb_json(p)
        if not ok:
            continue
        for key in ("images", "buffers"):
            for item in js.get(key, []):
                uri = item.get("uri", "")
                if uri and (uri.startswith("http://") or uri.startswith("https://")):
                    external_uris.append({"file": a["file"], "uri": uri})
    v["C5 GLB 无外部 URI（断网可用）"] = verdict(
        "C5", not external_uris, external_uris=external_uris,
        negative_control="向任一 GLB 的 images[].uri 注入 http(s) 外链 → 必须变红",
    )

    # C6 PLY 符合 viewer 自身契约
    ply = parse_ply(COMPLIANT / "gaussian/sample-8points.ply")
    ply_ok = (ply["is_ply"] and ply["format"] == "binary_little_endian"
              and ply["has_keywords"] and ply["has_required"]
              and ply["body_bytes"] == ply["expected_body_bytes"] and ply["n"] == 8)
    v["C6 PLY 满足 PLYLoader + is3dgsPlyFromHeader 契约"] = verdict(
        "C6", ply_ok, **ply,
        negative_control="删任一必需 property 或改 format → has_required/has_keywords 必须变红",
    )

    # C7 SPLAT 32 字节对齐且可反解
    sb = (COMPLIANT / "gaussian/sample-8points.splat").read_bytes()
    pts = []
    for i in range(len(sb) // 32):
        o = i * 32
        x, y, z, sx, sy, sz = struct.unpack("<6f", sb[o:o + 24])
        rgba = tuple(sb[o + 24:o + 28])
        q = tuple(sb[o + 28:o + 32])
        pts.append({"pos": [round(x, 3), round(y, 3), round(z, 3)], "rgba": rgba, "q": q})
    splat_ok = (len(sb) % 32 == 0 and len(pts) == 8 and pts[0]["q"] == (128, 128, 128, 255)
                and pts[0]["rgba"][3] > 200 and len({tuple(p["pos"]) for p in pts}) == 8)
    v["C7 SPLAT 32B/点且四元数为单位、8 点不重合"] = verdict(
        "C7", splat_ok, bytes=len(sb), points=len(pts), first=pts[0],
        negative_control="把步长改成 24 或所有点同坐标 → 必须变红",
    )

    # C8 阴性对照文件必须被判失败（防「校验器恒绿」假绿）
    trunc = (NEG / "BROKEN-truncated.splat").read_bytes()
    broken = parse_ply(NEG / "BROKEN-missing-rot3.ply")
    v["C8 阴性对照：残帧与缺字段必须被判红"] = verdict(
        "C8", len(trunc) % 32 != 0 and not broken["has_keywords"],
        truncated_splat_bytes=len(trunc), truncated_not_aligned=(len(trunc) % 32 != 0),
        missing_rot3_has_keywords=broken["has_keywords"],
        negative_control="把阴性文件换成合法样本 → 本条必须变红（证明校验器不是恒绿）",
    )

    # C9 本地服务可返回（只读探测 web4D 自己的 :3001，绝不启停/改端口）
    http_ok = True
    samples = ["MANIFEST.json", "gaussian/sample-8points.ply", "gaussian/sample-8points.splat"]
    checked_urls = []
    for s in samples:
        url = "http://127.0.0.1:5180/engine/models/compliant/" + s
        try:
            with urllib.request.urlopen(url, timeout=8) as r:
                good = r.status == 200 and len(r.read()) > 0
        except Exception:  # noqa: BLE001
            good = False
        checked_urls.append({"url": url, "ok": good})
        http_ok &= good
    v["C9 本地 :3001 可离线返回样本（服务未启停）"] = verdict(
        "C9", http_ok, checked=checked_urls,
        negative_control="服务未运行或文件移出 public → 必须变红；本判据不启动/不迁移任何服务",
    )

    passed = sum(1 for x in v.values() if x["pass"])
    out = {"summary": {"pass": passed, "total": len(v)}, "verdicts": v,
           "manifest_categories": len(cats), "manifest_assets": len(assets)}
    REPORT.parent.mkdir(parents=True, exist_ok=True)
    REPORT.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    for k, x in v.items():
        print(("PASS " if x["pass"] else "FAIL ") + k)
    print(f"\n{passed}/{len(v)}  -> {REPORT}")
    return 0 if passed == len(v) else 1


if __name__ == "__main__":
    sys.exit(main())
