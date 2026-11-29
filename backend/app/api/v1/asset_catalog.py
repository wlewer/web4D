"""统一资产目录（P0 单一真源）：4DV 采集 + Visionary 官方 + GLB 网格 → 一张表。

设计目标（维护成本）：
- 之前资产元数据散落在 6 处（引擎 ASSETS / Player 下拉 / 4DV 清单 / visionary assets.json /
  实验室墙列表 / GLB MANIFEST），已出过键名漂移、回滚后 sidecar 过期等事故。
- 本接口把它们聚合成统一 schema；UI 只读这里。`?renderer=engine|three` 可按渲染器过滤；
  `?all=1` 包含未就绪条目（available=false）。
- 纯只读、无副作用；不加载 ONNX（大文件），点数/球谐取自 sidecar（其来源已在构建期由 ONNX 实测）。
"""
from __future__ import annotations

import json
import re
from pathlib import Path

from fastapi import APIRouter

from app.api.v1 import real4dgs as R

router = APIRouter(tags=["asset-catalog"])

_PROJECT = Path(__file__).resolve().parents[4]
_VIS = _PROJECT / "4dgs-viewer" / "public" / "models" / "visionary"
_GLB = _PROJECT / "4dgs-viewer" / "public" / "models" / "compliant"
_GRACIA = _PROJECT / "gracia-local"


def _dv_poster(p: str) -> str:
    return f"/dv{p}" if p.startswith("/4dgs/") else p


def _four_dv(all_items: bool) -> list[dict]:
    out = []
    for it in R._manifest_items():
        info = R._case_info(it)
        ok = bool(info.get("onnx"))
        if not ok and not all_items:
            continue
        meta = info.get("meta") or {}
        sh = meta.get("sh") or None
        n = meta.get("N")
        out.append({
            "id": f"dv-{info['slug']}",
            "group": "4DV 官方采集",
            "kind": "4dgs",
            "renderer": "engine",
            "title": info["case"],
            "poster": _dv_poster(info.get("poster") or ""),
            "url": info.get("play_url") or "",
            "duration": info.get("duration") or 0,
            "window_seconds": info.get("window_seconds") or 0,
            "total_seconds": info.get("total_seconds") or 0,
            "point_count": n,
            "points": (f"{n:,} 点" if isinstance(n, int) else "—"),
            "sh": sh,
            "segments": info.get("segments") or 1,
            "sequence": info.get("sequence"),
            "sequence_error": info.get("sequence_error"),
            "fix": None,
            "audio": info.get("audio") or "",
            "source": info.get("source_ply") or "",
            "license": "4DV 官方公开 demo · 仅本机技术研究",
            "available": ok,
        })
    return out


def _visionary(all_items: bool) -> list[dict]:
    f = _VIS / "assets.json"
    if not f.exists():
        return []
    out = []
    for it in json.loads(f.read_text(encoding="utf-8")).get("items", []):
        slug = it.get("slug")
        if not slug:
            continue
        onnx = _VIS / f"{slug}.onnx"
        poster = _VIS / f"{slug}.png"
        ok = onnx.exists()
        if not ok and not all_items:
            continue
        is_avatar = it.get("kind") == "avatar"
        qs = [
            f"asset=/engine/models/visionary/{slug}.onnx",
            f"duration={it.get('duration') or 10}",
            "orbit=0",
            f"name={slug}",
            "embed=1",
            "selfplay=1",
        ]
        if it.get("fix"):
            qs.append(f"fix={it['fix']}")
        out.append({
            "id": f"vis-{slug}",
            "group": "Visionary 官方",
            "kind": "avatar" if is_avatar else "4dgs",
            "renderer": "engine",
            "title": it.get("label") or slug,
            "poster": f"/engine/models/visionary/{slug}.png" if poster.exists() else "",
            "url": "/engine/?" + "&".join(qs),
            "duration": it.get("duration") or 10,
            "point_count": None,
            "points": it.get("points") or "ONNX 缓冲",
            "sh": None if is_avatar else {"deg": 3, "coeffs": 15},
            "segments": 1,
            "fix": it.get("fix") or None,
            "audio": "",
            "source": it.get("source") or "Visionary 官方 ONNX",
            "license": "Visionary 官方示例（引擎 Apache-2.0）· 仅本机技术研究",
            "available": ok,
        })
    return out


def _gracia(all_items: bool) -> list[dict]:
    """Gracia 官方 demo（本地已下载的私有流）：mint v6/rigel v4，非高斯容器，原厂 PlayCanvas 渲染。
    单独分组 + 单独 renderer=iframe，作品墙明确标注，不混入自研高斯引擎。"""
    f = _GRACIA / "demos.json"
    if not f.exists():
        return []
    out = []
    try:
        demos = json.loads(f.read_text(encoding="utf-8"))
    except Exception:
        return []
    for d in demos:
        sid = d.get("streamingId")
        if not sid:
            continue
        ok = (_GRACIA / "stream" / sid / "header.json").exists()
        if not ok and not all_items:
            continue
        poster = _GRACIA / "posters" / f"{sid}.png"
        # 音频必须按「本地真有文件」判定，不能信 metadata 的 withAudio=True：
        # 5 个 demo 全写 withAudio=true，但 Juggler 官方 audioFileLink=None，
        # 其余 4 个只有补下 audio.wav 后本地才可播。
        wav = _GRACIA / "stream" / sid / "audio.wav"
        has_audio = wav.exists() and wav.stat().st_size > 0
        out.append({
            "id": f"gracia-{sid}",
            "group": "Gracia 官方流（原厂渲染 · 非高斯）",
            "kind": "stream",
            "renderer": "iframe",
            "title": d.get("label") or sid,
            "poster": f"/gracia/posters/{sid}.png" if poster.exists() else "",
            "url": f"/gracia/?stream={sid}",
            "duration": 0,
            "point_count": None,
            "points": "私有流 · mint v6/rigel v4",
            "sh": None,
            "segments": 1,
            "fix": None,
            # 有音频时给播放器与卡片用同源相对路径（5180 /gracia 静态目录）
            "audio": f"/gracia/stream/{sid}/audio.wav" if has_audio else "",
            "has_audio": has_audio,
            "source": "Gracia 官方 demo（本地 stream 镜像）",
            "license": "Gracia 官方 demo · 仅本机研究 · 原厂 PlayCanvas 渲染",
            "available": ok,
        })
    return out


def _store_mint(all_items: bool) -> list[dict]:
    """Gracia 商店整包 mint（用户指定 3 个作品）：与老 demo 同为原厂 PlayCanvas 渲染，
    可旋转+拖时间轴；已下载的 available=True 可点开，未下载的单列标「待下载」。"""
    f = _GRACIA / "mint-assets.json"
    if not f.exists():
        return []
    out = []
    for a in json.loads(f.read_text(encoding="utf-8")):
        mint = _GRACIA / a["file"]
        ok = mint.exists() and mint.stat().st_size > 0
        if not ok and not all_items:
            continue
        # 官方海报扩展名不统一（webp/avif/png），按实际存在的文件探测
        poster_rel = next((f"/gracia/mint/{a['id']}{ext}" for ext in (".webp", ".avif", ".png", ".jpg")
                           if (_GRACIA / "mint" / f"{a['id']}{ext}").exists()), "")
        out.append({
            "id": f"mint-{a['id']}",
            "group": "Gracia 商店作品（原厂渲染 · 可操控）",
            "kind": "stream",
            "renderer": "iframe",
            "title": a.get("title") or a["id"],
            "poster": poster_rel,
            "url": f"/gracia/?mint={a['id']}",
            "duration": 0,
            "point_count": None,
            "points": f"商店整包 · {a['bytes']/1e6:.0f} MB",
            "sh": None,
            "segments": 1,
            "fix": None,
            "audio": "",
            "has_audio": bool(a.get("audio")) and ok,
            "available": ok,
            "source": a.get("note") or "Gracia 商店官方采集",
            "license": "Gracia 商店 FREE 作品 · 仅本机技术研究 · 原厂 PlayCanvas 渲染",
        })
    return out


def _meshes(all_items: bool) -> list[dict]:
    f = _GLB / "MANIFEST.json"
    if not f.exists():
        return []
    d = json.loads(f.read_text(encoding="utf-8"))
    out = []
    for a in d.get("assets", []):
        name = a.get("name")
        poster = a.get("poster") or ""
        p = _GLB / poster
        ok = bool(name) and (_GLB / f"{name}.glb").exists()
        if not ok and not all_items:
            continue
        anim = len(a.get("animations") or []) > 0
        out.append({
            "id": f"glb-{name}",
            "group": "网格资产（Three.js）",
            "kind": "mesh-anim" if anim else "mesh",
            "renderer": "three",
            "title": name,
            "poster": f"/engine/models/compliant/{poster}" if p.exists() else "",
            "url": "/engine/assets-lab.html",
            "duration": 0,
            "point_count": None,
            "points": f"{(a.get('bytes') or 0) / 1048576:.1f} MiB",
            "sh": None,
            "segments": 1,
            "fix": None,
            "audio": "",
            "source": a.get("category") or "",
            "license": d.get("license_policy") or "CC0 / CC-BY（见实验室署名）",
            "available": ok,
        })
    return out


@router.get("/asset-catalog")
def asset_catalog(renderer: str = "", all: int = 0) -> dict:
    items = (_four_dv(bool(all)) + _visionary(bool(all)) + _gracia(bool(all))
             + _store_mint(bool(all)) + _meshes(bool(all)))
    if renderer in ("engine", "three", "iframe"):
        items = [x for x in items if x["renderer"] == renderer]
    counts = {
        "total": len(items),
        "engine": sum(1 for x in items if x["renderer"] == "engine"),
        "three": sum(1 for x in items if x["renderer"] == "three"),
        "iframe": sum(1 for x in items if x["renderer"] == "iframe"),
        "stream": sum(1 for x in items if x["kind"] == "stream"),
        "4dgs": sum(1 for x in items if x["kind"] == "4dgs"),
        "avatar": sum(1 for x in items if x["kind"] == "avatar"),
        "mesh": sum(1 for x in items if x["kind"].startswith("mesh")),
    }
    return {"items": items, "counts": counts, "generated_by": "web4d-asset-catalog"}


_ = re  # 保留 import 以备 slug 规则扩展
