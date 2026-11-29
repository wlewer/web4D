"""把已实拍的海报路径幂等回填进 MANIFEST.json。

背景：MANIFEST.json 是本地合规资产库的唯一真源，但它由
`tools/sync_compliant_assets.py`（要联网校验 SPDX）生成，拍摄海报不应触发联网。
本脚本只做「读 MANIFEST -> 按 posters/<Name>.png 实际存在与否写 poster 字段 -> 写回」，
纯本地、可重复执行、不碰其它字段。

用法：python tools/attach_posters.py
"""
from __future__ import annotations

import json
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "4dgs-viewer/public/models/compliant"
MANIFEST = OUT_DIR / "MANIFEST.json"
POSTERS = OUT_DIR / "posters"
# 宿主前端 :5180 与引擎 :3001 不同源。把海报镜像成 :5180 的 own-origin 静态资源，
# 总览页的海报墙无需跨域/代理，断网也能显示；镜像由本脚本维护，真源仍是 OUT_DIR。
FRONTEND = ROOT / "frontend/public/models/compliant"


def main() -> int:
    manifest = json.loads(MANIFEST.read_text(encoding="utf-8"))
    attached, missing = [], []
    for a in manifest["assets"]:
        rel = f"posters/{a['name']}.png"
        if (OUT_DIR / rel).is_file():
            a["poster"] = rel
            attached.append(a["name"])
        else:
            a["poster"] = None
            missing.append(a["name"])

    # 显式登记海报契约，便于后台/前端知道这些图是本机实拍而非外链缩略图
    manifest["poster_policy"] = {
        "generator": "tools/snap_asset_posters.cjs",
        "renderer": "THREE.WebGLRenderer (assets-lab, :3001)",
        "size": [480, 360],
        "rule": "对每个本地 GLB 由本机渲染器实拍，海报与模型一一对应；断网可用，禁止外链缩略图",
        "attached": len(attached),
    }
    MANIFEST.write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n"
    )

    # 镜像海报 + 生成宿主前端用的精简索引（避免前端硬编码数量，防止与真源漂移）
    mirror = FRONTEND / "posters"
    mirror.mkdir(parents=True, exist_ok=True)
    mirrored = 0
    for a in manifest["assets"]:
        if not a.get("poster"):
            continue
        src = OUT_DIR / a["poster"]
        shutil.copy2(src, mirror / src.name)
        mirrored += 1
    index = {
        "generated_from": "4dgs-viewer/public/models/compliant/MANIFEST.json",
        "renderer": manifest["poster_policy"]["renderer"],
        "offline_guarantee": manifest["offline_guarantee"],
        "total": len(manifest["assets"]),
        "category_count": manifest["category_count"],
        "cc_by_required": sum(1 for a in manifest["assets"] if a["attribution_required"]),
        "animated": sum(1 for a in manifest["assets"] if a.get("animations")),
        "posters": len(attached),
        "assets": [
            {
                "name": a["name"], "category": a["category"], "spdx": a["spdx"],
                "attribution_required": a["attribution_required"],
                "poster": a["poster"], "animations": len(a.get("animations") or []),
                "meshes": a["meshes"],
            }
            for a in manifest["assets"]
        ],
    }
    (FRONTEND / "INDEX.json").write_text(
        json.dumps(index, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n"
    )

    print(f"[posters] attached {len(attached)}/{len(manifest['assets'])} -> {MANIFEST.name}")
    print(f"[posters] mirrored {mirrored} PNG + INDEX.json -> {FRONTEND}")
    if missing:
        print(f"[posters] MISSING: {missing}")
    return 0 if not missing and mirrored == len(attached) else 1


if __name__ == "__main__":
    raise SystemExit(main())
