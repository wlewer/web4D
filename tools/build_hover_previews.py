#!/usr/bin/env python
"""构建作品墙悬浮 5 秒预览（animated WebP，同源可入库）。

素材来源：
  1. 4DV 官方公开 demo 的 webm（本机已有，YouTube 式 2D 预览，但能看出真实运动）
  2. Gracia detail.previews[].videoPreviewLink（小体积官方预览 MP4，下载到 models/sources/gracia/previews，运行时同源）
  3. 其余资产（Visionary 合成 / 缺预览案例）用本地海报做轻微推拉动画兜底，明确标 kind=poster

流程：下载 Gracia 预览 → 写 sources.json → Playwright 同源抽 12 帧 → PIL 合成 5s animated WebP。
用法：python tools/build_hover_previews.py
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import urllib.request
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
sys.path.insert(0, str(ROOT / "backend"))
from gracia_fetch import _req, detail  # noqa: E402
from app.core.asset_paths import ASSET_PATHS  # noqa: E402

API = "http://127.0.0.1:5180"
OUT = ASSET_PATHS["previews"]
FRAMES = ROOT / "verify/out/tmp/preview-frames"
TMP = ROOT / "verify/out/tmp"
GRACIA_VID = ASSET_PATHS["gracia"] / "previews"

# 4DV 官方预览 webm：优先用小体积版本；jazz 无独立 webm，走海报微动兜底。
DV_VIDEO = {
    "dv-newjazz": "/dv/4dgs/demo/new_jazz/new_jazz.webm",
    "dv-rocket": "/dv/4dgs/demo/rocket/rocket.webm",
    "dv-wedding": "/dv/4dgs/demo/wedding/wedding.webm",
    "dv-cat": "/dv/4dgs/demo/cat/cat.webm",
    "dv-timtalk": "/dv/4dgs/demo/new/timtalk.webm",
    "dv-corgi": "/dv/4dgs/demo/new/corgi.webm",
    "dv-dancecolor": "/dv/4dgs/demo/new/0512_dance_color.webm",
    "dv-dance": "/dv/4dgs/demo/new/dance.webm",
    "dv-ysjfsjg": "/dv/4dgs/demo/new/ysjf-sjg.webm",
    "dv-shikudtwd": "/dv/4dgs/demo/new/shiku_dtwd.webm",
    "dv-timtalkt1": "/dv/4dgs/demo/timtalk_t1/timtalk_vavs.webm",
}


def fetch_catalog() -> list[dict]:
    with urllib.request.urlopen(f"{API}/api/v1/asset-catalog", timeout=30) as r:
        return json.loads(r.read())["items"]


def gracia_sources() -> dict[str, str]:
    """返回 catalog id → 官方视频预览 URL（已下载到本地同源路径）。"""
    out: dict[str, str] = {}
    GRACIA_VID.mkdir(parents=True, exist_ok=True)
    jobs: list[tuple[str, str]] = []
    mint = json.loads((ASSET_PATHS["gracia"] / "mint-assets.json").read_text(encoding="utf-8"))
    for x in mint:
        # 只处理已实际下载的整包；on-the-court / amy-may 等仅登记项不浪费流量与磁盘。
        if x.get("available") is False or not (ASSET_PATHS["gracia"] / x["file"]).exists():
            continue
        jobs.append((f"mint-{x['id']}", x["contentId"]))
    for x in json.loads((ASSET_PATHS["gracia"] / "demos.json").read_text(encoding="utf-8")):
        jobs.append((f"gracia-{x['streamingId']}", x["id"]))

    for cid_key, content_id in jobs:
        try:
            d = detail(content_id)
            url = ((d.get("previews") or [{}])[0] or {}).get("videoPreviewLink")
            if not url:
                print(f"[skip] {cid_key}: detail 无 videoPreviewLink")
                continue
            dst = GRACIA_VID / f"{cid_key}.mp4"
            if not dst.exists() or dst.stat().st_size < 1024:
                with urllib.request.urlopen(_req(url), timeout=60) as r, dst.open("wb") as f:
                    f.write(r.read())
            out[cid_key] = f"/gracia/previews/{dst.name}"
            print(f"[video] {cid_key}: {dst.stat().st_size:,} B")
        except Exception as e:  # 单个失败不阻断整批，海报兜底
            print(f"[skip] {cid_key}: {type(e).__name__} {str(e)[:120]}")
    return out


def assemble(manifest: dict) -> None:
    for asset_id, info in manifest.items():
        d = FRAMES / asset_id
        files = sorted(d.glob("*.jpg"))
        if len(files) < 8:
            print(f"[warn] {asset_id}: 帧不足 {len(files)}，跳过")
            continue
        frames = [Image.open(f).convert("RGB") for f in files]
        frames[0].save(
            OUT / f"{asset_id}.webp",
            save_all=True,
            append_images=frames[1:],
            duration=4167 // len(frames),
            loop=0,
            quality=72,
            method=4,
        )
        for im in frames:
            im.close()


def main() -> int:
    OUT.mkdir(parents=True, exist_ok=True)
    FRAMES.mkdir(parents=True, exist_ok=True)
    TMP.mkdir(parents=True, exist_ok=True)

    catalog = fetch_catalog()
    items = [x for x in catalog if x.get("renderer") != "three"]
    gvid = gracia_sources()

    sources: dict[str, dict] = {}
    manifest: dict[str, dict] = {}
    for x in items:
        aid = x["id"]
        video = DV_VIDEO.get(aid) or gvid.get(aid)
        if video:
            sources[aid] = {"url": video, "kind": "video"}
            manifest[aid] = {"file": f"/previews/{aid}.webp", "kind": "video", "seconds": 5}
        elif x.get("poster"):
            sources[aid] = {"url": x["poster"], "kind": "poster"}
            manifest[aid] = {"file": f"/previews/{aid}.webp", "kind": "poster", "seconds": 5}

    src_file = TMP / "preview-sources.json"
    src_file.write_text(json.dumps(sources, ensure_ascii=False, indent=2), encoding="utf-8")
    env = os.environ.copy()
    env["NODE_PATH"] = env.get("NODE_PATH", "/d/HBuilderProjects/web3D/node_modules")
    subprocess.run(
        ["node", str(ROOT / "tools/capture_hover_preview_frames.cjs"), str(src_file), str(FRAMES)],
        cwd=ROOT, env=env, check=True,
    )
    assemble(manifest)
    (OUT / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"[done] {len(manifest)} 个预览，视频 {sum(1 for v in manifest.values() if v['kind']=='video')}，"
          f"海报兜底 {sum(1 for v in manifest.values() if v['kind']=='poster')}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
