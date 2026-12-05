"""统一资产目录（P0 单一真源）：4DV 采集 + Visionary 官方 + GLB 网格 → 一张表。

设计目标（维护成本）：
- 之前资产元数据散落在 6 处（引擎 ASSETS / Player 下拉 / 4DV 清单 / visionary assets.json /
  实验室墙列表 / GLB MANIFEST），已出过键名漂移、回滚后 sidecar 过期等事故。
- 本接口把它们聚合成统一 schema；UI 只读这里。`?renderer=engine|three` 可按渲染器过滤；
  `?all=1` 包含未就绪条目（available=false）。
- 目录读接口只读；不加载 ONNX（大文件），点数/球谐取自 sidecar（其来源已在构建期由 ONNX 实测）。
- 作品墙展示可见性单独落盘 config/wall-visibility.json（可入库，非 storage 运行时目录），
  由 GET/POST /api/v1/asset-visibility 管理；每条 catalog 输出 wall_enabled，作品墙据此过滤。
  默认全开：配置文件缺失/损坏一律降级为「全部显示」，不会因配置问题让作品墙空白。
"""
from __future__ import annotations

import json
import os
import re
import threading
import uuid
from datetime import date
from pathlib import Path

from urllib.parse import urlencode

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.api.v1 import real4dgs as R
from app.core.license import is_expired, load_license
from app.core.asset_paths import ASSET_PATHS

router = APIRouter(tags=["asset-catalog"])

_PROJECT = Path(__file__).resolve().parents[4]
_MODELS = ASSET_PATHS["models"]
_SEQ = _MODELS / "4DGS" / "sequences"
_VIS = _MODELS / "4DGS" / "visionary"
_GLB = _MODELS / "3DGS" / "compliant"
_GRACIA = ASSET_PATHS["gracia"]
# 作品墙悬浮 5 秒预览：构建期生成的 animated WebP，与海报同源可入库。
_PREVIEWS = ASSET_PATHS["previews"]
# 作品墙展示开关的持久化位置：默认 config/，可在 asset-paths.json 里改到 models/state。
_VISIBILITY = ASSET_PATHS["wallVisibility"]
_VIS_LOCK = threading.Lock()


def _load_disabled() -> set[str]:
    """读隐藏 id 集合。任何读/解析失败都降级为「全部显示」——配置坏了不能让作品墙空白。"""
    try:
        d = json.loads(_VISIBILITY.read_text(encoding="utf-8"))
        return {str(x) for x in (d.get("disabled") or []) if isinstance(x, str)}
    except (OSError, ValueError, AttributeError, TypeError):
        return set()


def _save_disabled(disabled: set[str]) -> None:
    """原子写：tmp 名带 pid+uuid（固定 tmp 名在 Windows 撞 WinError 32 / Linux 交错写）。"""
    _VISIBILITY.parent.mkdir(parents=True, exist_ok=True)
    tmp = _VISIBILITY.with_name(f".{_VISIBILITY.name}.{os.getpid()}.{uuid.uuid4().hex}.tmp")
    payload = {"version": 1, "updated": date.today().isoformat(), "disabled": sorted(disabled)}
    try:
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        os.replace(tmp, _VISIBILITY)
    finally:
        if tmp.exists():
            tmp.unlink(missing_ok=True)


def _wall_ids() -> set[str]:
    """当前 available 且非 three 的资产 id——可见性开关的合法白名单。
    注意：不看 wall_enabled，否则已被隐藏的资产不在白名单里，就再也无法重新启用。"""
    return {x["id"] for x in asset_catalog()["items"] if x["renderer"] != "three"}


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
        lic, lic_errors = load_license(_SEQ / str(info["slug"]) / "license.json", expected_slug=str(info["slug"]))
        publishable = bool(lic and lic.get("publishable") and not is_expired(lic))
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
            "license": (lic or {}).get("license") or "4DV 官方公开 demo · 仅本机技术研究",
            "publishable": publishable,
            "license_expires": (lic or {}).get("expiry") or "",
            "allowed_domains": (lic or {}).get("allowed_domains") or [],
            "license_error": (lic_errors[0] if lic_errors else None),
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
            f"asset=/engine/models/4DGS/visionary/{slug}.onnx",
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
            "poster": f"/engine/models/4DGS/visionary/{slug}.png" if poster.exists() else "",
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
    """Gracia 官方 demo（本地已下载的私有流）：mint v6/rigel v4 私有 4DGS 编码，原厂 PlayCanvas 渲染。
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
            "points": "私有编码 · mint v6/rigel v4",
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



_SUBMISSIONS = ASSET_PATHS["submissions"] / "index.json"


def _full_variants() -> list[dict]:
    """独立完整档：sequences/<case>/full/，不覆盖 hq/mq，卡片显式标“完整档”。"""
    specs = [
        ("cat", "猫 · 完整档", "/dv/4dgs/demo/cat/cat.jpg", "cat", ""),
        ("newjazz", "新爵士 · 完整档", "/dv/4dgs/demo/new_jazz/new_jazz.jpg", "new_jazz",
         "/dv/4dgs/demo/new_jazz/new_jazz_audio.wav"),
    ]
    out = []
    for case, title, poster, source_case, audio_rel in specs:
        root = _SEQ / case / "full"
        mf = root / "manifest.json"
        first = root / "00.onnx"
        motion = root / "00.motion.bin"
        meta_f = root / "00.meta.json"
        if not (mf.is_file() and first.is_file() and motion.is_file() and meta_f.is_file()):
            continue
        try:
            manifest = json.loads(mf.read_text(encoding="utf-8"))
            meta = json.loads(meta_f.read_text(encoding="utf-8"))
        except Exception:
            continue
        segs = manifest.get("segments") or []
        if len(segs) < 1:
            continue
        total = float(manifest.get("duration") or 0)
        window = float(segs[0].get("dur") or 5)
        n = int(meta.get("N") or 0)
        sh = meta.get("sh") or None
        q = {
            "asset": f"/engine/models/4DGS/sequences/{case}/full/00.onnx",
            "motion": f"/engine/models/4DGS/sequences/{case}/full/00.motion.bin",
            "duration": f"{total:g}", "window": f"{window:g}",
            "seq": f"/engine/models/4DGS/sequences/{case}/full/manifest.json",
            "orbit": "0", "name": f"{case}-full", "fit": "1",
        }
        poster_path = ASSET_PATHS["dv"] / poster.removeprefix("/dv/").lstrip("/")
        audio = audio_rel if audio_rel and (
            ASSET_PATHS["dv"] / audio_rel.removeprefix("/dv/").lstrip("/")).is_file() else ""
        if audio:
            q["audio"] = audio
        out.append({
            "id": f"full-{case}",
            "group": "4DGS 完整档（实验）",
            "kind": "4dgs",
            "renderer": "engine",
            "title": title,
            "poster": poster if poster_path.is_file() else "",
            "url": "/engine/?" + urlencode(q),
            "duration": total,
            "window_seconds": window,
            "total_seconds": total,
            "point_count": n,
            "points": f"{n:,} 点 · 完整档",
            "sh": sh,
            "segments": len(segs),
            "sequence": f"/engine/models/4DGS/sequences/{case}/full/manifest.json",
            "full": True,
            "fix": None,
            "audio": audio,
            "has_audio": bool(audio),
            "available": True,
            "publishable": False,
            "source": f"models/sources/4dv/4dgs/demo/{source_case} · 全量/保护过滤",
            "license": "4DV 官方 demo · research-only · 仅本机研究",
        })
    return out


def _submissions() -> list[dict]:
    """用户提交的 4DGS：index.json 由 /api/v1/submissions 构建成功后写入。"""
    if not _SUBMISSIONS.is_file():
        return []
    try:
        data = json.loads(_SUBMISSIONS.read_text(encoding="utf-8"))
    except Exception:
        return []
    out = []
    for it in data.get("items", []):
        if not it.get("published"):
            continue
        poster = _MODELS / str(it.get("poster_rel") or "")
        mode = it.get("mode") or "canonical"
        if mode == "static-3dgs-sequence":
            seq = _MODELS / str(it.get("sequence_rel") or "")
            first = _MODELS / str(it.get("asset_rel") or "")
            if not seq.is_file() or not first.is_file():
                continue
            q = {
                "frames": f"/engine/models/{it['sequence_rel']}",
                "duration": it.get("duration") or 4,
                "name": it.get("title") or it.get("id"),
                "orbit": "0", "fit": "1",
            }
            rot = it.get("rotation") or [0, 0, 0]
            pos = it.get("position") or [0, 0, 0]
            if any(abs(float(v)) > 1e-6 for v in rot):
                q["rot"] = ",".join(f"{float(v):g}" for v in rot)
            if any(abs(float(v)) > 1e-6 for v in pos):
                q["pos"] = ",".join(f"{float(v):g}" for v in pos)
            if abs(float(it.get("scale") or 1) - 1) > 1e-6:
                q["scale"] = f"{float(it['scale']):g}"
            cam = it.get("camera")
            if (isinstance(cam, (list, tuple)) and len(cam) == 6
                    and all(isinstance(v, (int, float)) for v in cam)):
                q["cam"] = ",".join(f"{float(v):g}" for v in cam)
            prev_rel = str(it.get("preview_rel") or "")
            preview_url = (f"/engine/models/{prev_rel}"
                           if prev_rel and (_MODELS / prev_rel).is_file() else None)
            out.append({
                "id": it["id"], "group": "用户提交 · 逐帧静态 3DGS", "kind": "4dgs",
                "renderer": "engine", "title": it.get("title") or it["id"],
                "poster": f"/engine/models/{it['poster_rel']}" if poster.is_file() else "",
                "preview": preview_url,
                "created_at": it.get("created_at") or "",
                "url": "/engine/?" + urlencode(q),
                "duration": it.get("duration") or 0,
                "total_seconds": it.get("duration") or 0,
                "point_count": it.get("points"),
                "points": f"{int(it.get('points') or 0):,} 点 · 逐帧序列",
                "sh": {"deg": it.get("sh_deg") or 0, "coeffs": 3 * (int(it.get("sh_deg") or 0) + 1) ** 2},
                "segments": int(it.get("frames") or 1), "sequence": f"/engine/models/{it['sequence_rel']}",
                "mode": mode, "fix": None, "audio": "", "has_audio": False,
                "available": True, "publishable": True,
                "source": it.get("description") or "本机提交 · 逐帧静态 3DGS",
                "license": "用户声明已授权 · 仅本机展示",
            })
            continue
        asset = _MODELS / str(it.get("asset_rel") or "")
        motion = _MODELS / str(it.get("motion_rel") or "")
        if not asset.is_file() or not motion.is_file():
            continue
        q = {
            "asset": f"/engine/models/{it['asset_rel']}",
            "motion": f"/engine/models/{it['motion_rel']}",
            "duration": it.get("duration") or 4,
            "name": it.get("title") or it.get("id"),
            "orbit": "0", "fit": "1",
        }
        rot = it.get("rotation") or [0, 0, 0]
        pos = it.get("position") or [0, 0, 0]
        if any(abs(float(v)) > 1e-6 for v in rot):
            q["rot"] = ",".join(f"{float(v):g}" for v in rot)
        if any(abs(float(v)) > 1e-6 for v in pos):
            q["pos"] = ",".join(f"{float(v):g}" for v in pos)
        if abs(float(it.get("scale") or 1) - 1) > 1e-6:
            q["scale"] = f"{float(it['scale']):g}"
        bbox = it.get("bbox")
        if (isinstance(bbox, (list, tuple)) and len(bbox) == 2
                and all(isinstance(v, (list, tuple)) and len(v) == 3 for v in bbox)):
            q["bbox"] = ",".join(f"{float(v):g}" for v in (*bbox[0], *bbox[1]))
        out.append({
            "id": it["id"], "group": "用户提交 · 4DGS", "kind": "4dgs",
            "renderer": "engine", "title": it.get("title") or it["id"],
            "poster": f"/engine/models/{it['poster_rel']}" if poster.is_file() else "",
            "created_at": it.get("created_at") or "",
            "url": "/engine/?" + urlencode(q),
            "duration": it.get("duration") or 0,
            "point_count": it.get("points"),
            "points": f"{int(it.get('points') or 0):,} 点 · 用户提交",
            "sh": {"deg": it.get("sh_deg") or 0, "coeffs": 3 * (int(it.get("sh_deg") or 0) + 1) ** 2},
            "segments": 1, "fix": None, "audio": "", "has_audio": False,
            "available": True, "publishable": True,
            "source": it.get("description") or "本机提交 · PLY 逐帧拟合",
            "license": "用户声明已授权 · 仅本机展示",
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
            "poster": f"/engine/models/3DGS/compliant/{poster}" if p.exists() else "",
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
def asset_catalog(renderer: str = "", all: int = 0, publishable: int = 0) -> dict:
    items = (_full_variants() + _four_dv(bool(all)) + _visionary(bool(all)) + _gracia(bool(all))
             + _store_mint(bool(all)) + _submissions() + _meshes(bool(all)))
    # 作品墙展示开关：默认全开；隐藏 id 只影响 wall_enabled，不删条目（资产库仍需列出全部）。
    disabled = _load_disabled()
    for x in items:
        x["wall_enabled"] = x["id"] not in disabled
        # 悬浮预览缺省为 null：没生成的资产退回静态海报，不让卡片空白。
        # 提交资产的 preview 已由资产目录给出（/engine/models/…preview.webp），不要覆盖。
        preview = _PREVIEWS / f"{x['id']}.webp"
        if not x.get("preview"):
            x["preview"] = f"/previews/{x['id']}.webp" if preview.exists() else None
    if renderer in ("engine", "three", "iframe"):
        items = [x for x in items if x["renderer"] == renderer]
    if publishable:
        items = [x for x in items if x.get("publishable")]
    counts = {
        "total": len(items),
        "engine": sum(1 for x in items if x["renderer"] == "engine"),
        "three": sum(1 for x in items if x["renderer"] == "three"),
        "iframe": sum(1 for x in items if x["renderer"] == "iframe"),
        "stream": sum(1 for x in items if x["kind"] == "stream"),
        "4dgs": sum(1 for x in items if x["kind"] == "4dgs"),
        "avatar": sum(1 for x in items if x["kind"] == "avatar"),
        "mesh": sum(1 for x in items if x["kind"].startswith("mesh")),
        "publishable": sum(1 for x in items if x.get("publishable")),
    }
    return {"items": items, "counts": counts, "generated_by": "web4d-asset-catalog"}


class VisibilityChange(BaseModel):
    id: str
    enabled: bool


@router.get("/asset-visibility")
def get_asset_visibility() -> dict:
    """作品墙展示开关现状：返回隐藏 id 与可上墙资产总数（资产库控制台用）。"""
    valid = _wall_ids()
    disabled = sorted(_load_disabled() & valid)  # 过滤已失效 id，避免陈旧配置污染统计
    return {
        "version": 1,
        "disabled": disabled,
        "valid_total": len(valid),
        "shown": len(valid) - len(disabled),
    }


@router.post("/asset-visibility")
def set_asset_visibility(body: VisibilityChange) -> dict:
    """切换单个资产在作品墙的展示。id 必须在当前可上墙白名单内，杜绝任意 key 注入。"""
    valid = _wall_ids()
    if body.id not in valid:
        raise HTTPException(404, f"资产不在可上墙白名单：{body.id}")
    with _VIS_LOCK:
        disabled = _load_disabled()
        if body.enabled:
            disabled.discard(body.id)
        else:
            disabled.add(body.id)
        _save_disabled(disabled)
    kept = sorted(disabled)
    return {
        "id": body.id, "enabled": body.enabled, "disabled": kept,
        "valid_total": len(valid), "shown": len(valid - disabled),
    }


_ = re  # 保留 import 以备 slug 规则扩展
