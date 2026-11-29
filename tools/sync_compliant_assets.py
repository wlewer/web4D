#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""合规离线资产同步器（Khronos glTF-Sample-Assets 官方仓库）。

用途：为 web4D 的「调用 / 测试 / 研发」准备多类别本地样本。
边界（务必遵守）：
  * 只访问 KhronosGroup/glTF-Sample-Assets 官方 raw 文件，白名单驱动，不遍历、不爬取页面。
  * 下载前逐个读官方 metadata.json，SPDX 必须 ∈ ALLOWED_SPDX；任何 CC-BY-NC / LicenseRef-* 直接拒绝。
  * 下载后校验 GLB 头 declared length == 实际字节（残帧必须失败），并解析 JSON chunk 提取能力标签。
  * 产物全部落在 4dgs-viewer/public/models/compliant/，运行时零外网依赖。
  * 与 Fab.com 无关：Fab 页面资源禁止自动化抓取（Fab ToS 1.8），本工具不含任何 Fab 逻辑。

用法：
  .venv/Scripts/python.exe tools/sync_compliant_assets.py                # 同步全部白名单（幂等）
  .venv/Scripts/python.exe tools/sync_compliant_assets.py --verify-only   # 只体检已落地资产
"""
from __future__ import annotations

import argparse
import concurrent.futures
import datetime as dt
import json
import pathlib
import struct
import sys
import urllib.error
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parents[1]
OUT_DIR = ROOT / "4dgs-viewer/public/models/compliant"
GLB_DIR = OUT_DIR / "glb"
GAUSSIAN_DIR = OUT_DIR / "gaussian"
REPORT_DIR = ROOT / "verify/out/audit"

RAW = "https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/main"
ALLOWED_SPDX = {"CC0-1.0", "CC-BY-4.0"}
CHUNK = 256 * 1024  # Range 分片大小：慢链路下每片约 15s，避免一次性 read() 超时丢字节

# 类别 -> (测试用途, [模型名])。名字以官方 model-index.json / metadata.json 为准。
# 选取原则：优先小体积、可断言的 testing 样本；高精度美术大件（8~13MB）只保留 1 个代表。
CATEGORIES: dict[str, tuple[str, list[str]]] = {
    "scan-object": (
        "扫描实物 / PBR 道具（对应 Fab Carrot 那一类，合法替代）；测贴图完整性、法线与粗糙度",
        ["Avocado"],
    ),
    "pbr-material": (
        "金属度/粗糙度参数扫描基准；测 PBR 材质通道（无贴图版 291KB，比 11MB 贴图版更适合回归）",
        ["MetalRoughSpheresNoTextures"],
    ),
    "material-extension": (
        "KHR_materials_sheen 扩展；测扩展声明与降级",
        ["SheenTestGrid"],
    ),
    "alpha-blend": (
        "alphaMode OPAQUE/MASK/BLEND 三态；测透明排序",
        ["AlphaBlendModeTest"],
    ),
    "coordinate-transform": (
        "朝向与负缩放；本机 4DV HQ 资产曾倒立，这两个是复现/校正的标准用例",
        ["OrientationTest", "NegativeScaleTest"],
    ),
    "vertex-uv": (
        "顶点色与多 UV 集；测属性读取与纹理坐标",
        ["VertexColorTest", "TextureCoordinateTest"],
    ),
    "animation-clip": (
        "LINEAR / STEP / CUBICSPLINE 三种动画插值；测时间轴与时钟驱动",
        ["InterpolationTest"],
    ),
    "morph-target": (
        "morph primitive 边界；测形变目标解析",
        ["MorphPrimitivesTest"],
    ),
    "instancing": (
        "EXT_mesh_gpu_instancing；测实例化扩展",
        ["SimpleInstancing"],
    ),
}

# 已在上一轮落地、许可已人工核实的资产（不重复下载，但纳入 MANIFEST）
LEGACY = {
    "Fox.glb": {
        "category": "skeletal-animation",
        "purpose": "骨骼动画角色（Survey/Walk/Run 三 clip）；测骨骼蒙皮与动画驱动",
        "spdx": ["CC0-1.0", "CC-BY-4.0"],
        "credit": "Fox model (c) 2014 PixelMannen, CC0 1.0; rigging and animation (c) 2014 tomkranis, CC-BY 4.0; glTF conversion (c) 2017 AsoboStudio and scurest, CC-BY 4.0.",
    },
    "CesiumMan.glb": {
        "category": "skeletal-animation",
        "purpose": "骨骼动画人形（walk）；测蒙皮与动画循环",
        "spdx": ["CC-BY-4.0"],
        "credit": "CesiumMan (c) 2017 Cesium, CC-BY 4.0. Cesium logo (c) 2015 Cesium; legal-mark notice applies, no trademark rights granted.",
    },
    "AnimatedMorphCube.glb": {
        "category": "morph-target",
        "purpose": "morph target 动画；测形变插值",
        "spdx": ["CC0-1.0"],
        "credit": "AnimatedMorphCube (c) Microsoft, CC0 1.0.",
    },
    "ToyCar.glb": {
        "category": "embedded-texture",
        "purpose": "内嵌 8 张贴图的自包含 GLB；实证「JPEG/PNG 贴图本就融在 GLB 里」",
        "spdx": ["CC0-1.0"],
        "credit": "ToyCar (c) Guido Odendahl, Eric Chadwick, CC0 1.0.",
    },
}


def http_get(url: str, timeout: int = 60, retry: int = 3, range_from: int = 0) -> bytes:
    headers = {"User-Agent": "web4D-compliant-asset-sync/1.0"}
    if range_from:
        headers["Range"] = f"bytes={range_from}-"
    last: Exception | None = None
    for _ in range(retry):
        try:
            req = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read()
        except Exception as e:  # noqa: BLE001 - 网络错误统一重试
            last = e
    raise RuntimeError(f"GET failed: {url} :: {last}")


def range_get(url: str, start: int, size: int, timeout: int = 120, retry: int = 3) -> tuple[bytes, int | None]:
    """按 Range 取一片；返回 (数据, 服务端声明的总长度)。

    一次性 read() 整文件在慢链路上超时会把已收字节全部丢弃，重试多少次都拿不全；
    分片后断点可保留，是本项目实测出来的必要修正（2026-11-16）。
    """
    headers = {
        "User-Agent": "web4D-compliant-asset-sync/1.0",
        "Range": f"bytes={start}-{start + size - 1}",
    }
    last: Exception | None = None
    for _ in range(retry):
        try:
            req = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(req, timeout=timeout) as r:
                data = r.read()
                cr = r.headers.get("Content-Range", "")
                tail = cr.rsplit("/", 1)[-1] if "/" in cr else ""
                total = int(tail) if tail.isdigit() else None
                if start > 0 and r.status == 200:
                    raise RuntimeError("server ignored Range (200 instead of 206)")
                return data, total
        except Exception as e:  # noqa: BLE001
            last = e
    raise RuntimeError(f"range GET failed at {start}: {last}")


def official_metadata(name: str) -> dict:
    return json.loads(http_get(f"{RAW}/Models/{name}/metadata.json", timeout=40).decode("utf-8"))


def official_index() -> dict[str, str]:
    data = json.loads(http_get(f"{RAW}/Models/model-index.json", timeout=60).decode("utf-8"))
    return {
        x["name"]: x["variants"]["glTF-Binary"]
        for x in data
        if x["variants"].get("glTF-Binary")
    }


def check_spdx(name: str, meta: dict) -> tuple[bool, list[str], list[str]]:
    legal = meta.get("legal", [])
    spdx = [(x.get("spdx") or x.get("license") or "").strip() for x in legal]
    rejected = [s for s in spdx if s not in ALLOWED_SPDX]
    return (not rejected and bool(spdx)), spdx, rejected


def inspect_glb(path: pathlib.Path) -> dict:
    """GLB 头 + JSON chunk 解析；残帧直接抛错。"""
    b = path.read_bytes()
    if len(b) < 20:
        raise ValueError(f"{path.name}: too short ({len(b)} bytes)")
    magic, ver, declared = struct.unpack("<4sII", b[:12])
    if magic != b"glTF" or ver != 2:
        raise ValueError(f"{path.name}: bad magic/version {magic!r} v{ver}")
    if declared != len(b):
        raise ValueError(f"{path.name}: INCOMPLETE declared={declared} actual={len(b)}")
    off, js = 12, None
    while off + 8 <= len(b):
        clen, ctype = struct.unpack("<I4s", b[off:off + 8])
        off += 8
        if ctype == b"JSON":
            js = json.loads(b[off:off + clen].decode("utf-8"))
        off += clen
    if js is None:
        raise ValueError(f"{path.name}: no JSON chunk")
    return {
        "bytes": len(b),
        "complete": True,
        "animations": [a.get("name", f"clip{i}") for i, a in enumerate(js.get("animations", []))],
        "meshes": len(js.get("meshes", [])),
        "materials": len(js.get("materials", [])),
        "images_embedded": len(js.get("images", [])),
        "extensions_required": js.get("extensionsRequired", []),
        "extensions_used": js.get("extensionsUsed", []),
        "scenes": len(js.get("scenes", [])),
        "generator": js.get("asset", {}).get("generator", ""),
    }


def download_one(name: str, filename: str, meta: dict, verify_only: bool) -> dict:
    dest = GLB_DIR / f"{name}.glb"
    ok, spdx, rejected = check_spdx(name, meta)
    entry: dict = {
        "file": f"glb/{name}.glb",
        "name": name,
        "spdx": spdx,
        "credit": "; ".join(
            f"{x.get('artist', 'Unknown')} (c) {x.get('year', '?')}, {x.get('spdx') or x.get('license')}"
            for x in meta.get("legal", [])
        ),
        "attribution_required": any(s == "CC-BY-4.0" for s in spdx),
        "summary": meta.get("summary", ""),
    }
    if not ok:
        entry["error"] = f"SPDX rejected: {rejected}"
        return entry

    if dest.exists():
        try:
            info = inspect_glb(dest)
            entry.update(info)
            entry["status"] = "already-complete"
            return entry
        except ValueError:
            dest.unlink()  # 残帧，重下

    if verify_only:
        entry["status"] = "missing"
        return entry

    url = f"{RAW}/Models/{name}/glTF-Binary/{filename}"
    tmp = dest.with_suffix(".part")
    # 上次进程被中断留下的 .part 若已完整，直接收编，不重复下载
    if tmp.exists():
        try:
            info0 = inspect_glb(tmp)
            tmp.replace(dest)
            entry.update(info0)
            entry["status"] = "downloaded-from-part"
            return entry
        except ValueError:
            pass

    have = tmp.stat().st_size if tmp.exists() else 0
    total: int | None = None
    step = 0
    for step in range(400):  # 上限 100MB，防死循环
        if total is not None and have >= total:
            break
        try:
            chunk, t = range_get(url, have, CHUNK)
        except RuntimeError as e:
            entry.setdefault("warnings", []).append(str(e)[:140])
            break
        if t is not None:
            total = t
        if not chunk:
            break
        with tmp.open("ab") as f:
            f.write(chunk)
        have += len(chunk)
        if total is None:  # 服务端忽略 Range，一次返回了全文件
            break
    try:
        info = inspect_glb(tmp)
    except (ValueError, FileNotFoundError) as e:
        entry["error"] = f"incomplete after {step + 1} chunks (have={have}/{total}): {e}"
        return entry  # 保留 .part，下次可续传
    tmp.replace(dest)
    entry.update(info)
    entry["status"] = "downloaded"
    entry["chunks"] = step + 1
    return entry


def build_manifest(entries: list[dict]) -> dict:
    by_name = {e["name"]: e for e in entries}
    cats = {}
    for cat, (purpose, names) in CATEGORIES.items():
        cats[cat] = {"purpose": purpose, "assets": [f"glb/{n}.glb" for n in names]}
    # legacy 类别
    for fn, info in LEGACY.items():
        cats.setdefault(info["category"], {"purpose": "上一轮已落地的合法动画/贴图书目", "assets": []})
        if fn not in cats[info["category"]]["assets"]:
            cats[info["category"]]["assets"].append(fn)

    assets = []
    for e in entries:
        cat = next((c for c, (_, names) in CATEGORIES.items() if e["name"] in names), "other")
        assets.append({**e, "category": cat, "purpose": CATEGORIES[cat][0] if cat in CATEGORIES else ""})
    for fn, info in LEGACY.items():
        p = OUT_DIR / fn
        rec = {
            "file": fn, "name": fn[:-4], "category": info["category"],
            "purpose": info["purpose"], "spdx": info["spdx"], "credit": info["credit"],
            "attribution_required": any(s == "CC-BY-4.0" for s in info["spdx"]),
            "status": "legacy",
        }
        if p.exists():
            try:
                rec.update(inspect_glb(p))
            except ValueError as ex:
                rec["error"] = str(ex)
        else:
            rec["error"] = "missing"
        assets.append(rec)

    # 自建 4DGS 原生格式样本
    gaussian = []
    for p in sorted(GAUSSIAN_DIR.glob("*")):
        if p.is_file() and p.suffix != ".json":
            gaussian.append({"file": f"gaussian/{p.name}", "bytes": p.stat().st_size})
    if gaussian:
        cats["gaussian-native"] = {
            "purpose": "按 viewer 自身 PLYLoader/SplatLoader 字段契约生成的最小合法样本；测试加载器分派与解析",
            "assets": [g["file"] for g in gaussian],
        }

    # 海报：tools/snap_asset_posters.cjs 对每个 GLB 由本机 Three.js 渲染器实拍。
    # 只有真实存在的 PNG 才登记，网格列表绝不出现裂图；离线重拍用 tools/attach_posters.py。
    for a in assets:
        rel = f"posters/{a['name']}.png"
        a["poster"] = rel if (OUT_DIR / rel).is_file() else None

    return {
        "generated_at": dt.datetime.now().isoformat(timespec="seconds"),
        "source_repository": "https://github.com/KhronosGroup/glTF-Sample-Assets",
        "license_policy": {
            "allowed_spdx": sorted(ALLOWED_SPDX),
            "rule": "下载前读官方 metadata.json 的 legal[].spdx；CC-BY-NC / LicenseRef-* / Poser-EULA 一律拒绝",
            "note": "Fab.com 页面资源不在本工具范围内，禁止自动化抓取（Fab ToS 1.8）",
        },
        "offline_guarantee": "全部为自包含二进制；运行时不请求任何外部 URL/CDN",
        "poster_policy": {
            "generator": "tools/snap_asset_posters.cjs",
            "renderer": "THREE.WebGLRenderer (assets-lab, :3001)",
            "size": [480, 360],
            "rule": "对每个本地 GLB 由本机渲染器实拍，海报与模型一一对应；断网可用，禁止外链缩略图",
            "attached": sum(1 for a in assets if a.get("poster")),
        },
        "categories": cats,
        "category_count": len(cats),
        "assets": assets,
        "rejected_examples": [
            "DamagedHelmet: 含 CC-BY-NC-4.0（禁商用）",
            "BrainStem: LicenseRef-Poser-EULA",
            "BoxTexturedNonPowerOfTwo / CompareTransmission: 含 LicenseRef-LegalMark-*",
        ],
    }


def write_attribution(manifest: dict) -> None:
    """由 MANIFEST 自动生成人类可读署名清单，避免新增资产时漏掉 CC-BY 法定义务。"""
    items = [
        {
            "file": a["file"],
            "category": a["category"],
            "license": a.get("spdx", []),
            "credit": a.get("credit", ""),
            "attribution_required": bool(a.get("attribution_required")),
        }
        for a in manifest["assets"]
    ]
    out = {
        "purpose": "离线动态展示与研发测试用合法资产署名清单。全部来自 KhronosGroup/glTF-Sample-Assets 官方仓库或自建样本，非 Fab 抓取物。CC-BY 资产在展示界面必须署名。",
        "source_repository": "https://github.com/KhronosGroup/glTF-Sample-Assets",
        "downloaded_at": dt.date.today().isoformat(),
        "generated_from": "MANIFEST.json（由 tools/sync_compliant_assets.py 自动生成，请勿手改）",
        "offline_guarantee": "GLB 自包含（几何/材质/贴图/动画内嵌）；运行时不需要任何外部 URL、CDN 或网络请求。",
        "assets": items,
        "gaussian_samples": {
            "license": "自建样本，web4D 项目自有，无第三方署名义务",
            "contract": "4dgs-viewer/public/models/compliant/gaussian/SAMPLES.json",
        },
        "usage_rules": [
            "CC-BY-4.0 资产在展示页必须显示 credit；建议保留本文件随资产一同分发。",
            "不得把这些资产声明为自有或原始创作。",
            "本目录与 Fab.com 无关：Fab 商品为付费/许可内容，其页面资源禁止自动化抓取（Fab ToS 1.8）。",
            "若后续改用 Fab 官方领取/购买取得的资产，须按 Fab EULA 单独登记，不得与本目录混同。",
            "许可白名单仅 CC0-1.0 / CC-BY-4.0；CC-BY-NC 与 LicenseRef-* 一律拒绝入库（见 MANIFEST.rejected_examples）。",
        ],
    }
    (OUT_DIR / "ATTRIBUTION.json").write_text(
        json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8"
    )


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--verify-only", action="store_true", help="只体检已落地资产，不联网下载")
    ap.add_argument("--report", default=str(REPORT_DIR / "compliant-assets-report.json"))
    a = ap.parse_args()

    GLB_DIR.mkdir(parents=True, exist_ok=True)
    GAUSSIAN_DIR.mkdir(parents=True, exist_ok=True)

    print("[1/3] 读取官方索引与许可元数据 ...")
    index = official_index()
    names = [n for names_ in CATEGORIES.values() for n in names_[1]]
    missing_index = [n for n in names if n not in index]
    if missing_index:
        print(f"  !! 官方索引无 glTF-Binary 变体: {missing_index}")

    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as ex:
        metas = dict(zip(names, ex.map(official_metadata, names)))

    rejected = []
    for n in names:
        ok, spdx, bad = check_spdx(n, metas[n])
        if not ok:
            rejected.append({"name": n, "spdx": spdx, "rejected": bad})
    if rejected:
        print(f"  !! SPDX 拒绝 {len(rejected)} 个: {rejected}")
    else:
        print(f"  SPDX 全部合规（{len(names)} 个，仅 CC0-1.0 / CC-BY-4.0）")

    print("[2/3] 同步并校验 GLB ...")
    todo = [n for n in names if n in index]
    with concurrent.futures.ThreadPoolExecutor(max_workers=5) as ex:
        entries = list(ex.map(
            lambda n: download_one(n, index[n], metas[n], a.verify_only), todo
        ))

    for e in entries:
        flag = "ERR " if e.get("error") else ("OK  " if e.get("complete") else "MISS")
        print(f"  {flag} {e['name']:28s} {e.get('bytes', 0):>10} B  {e.get('status', '')} "
              f"anim={len(e.get('animations', []))} ext={e.get('extensions_used', [])}")

    manifest = build_manifest(entries)
    (OUT_DIR / "MANIFEST.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    write_attribution(manifest)

    report = {
        "verify_only": a.verify_only,
        "spdx_rejected": rejected,
        "downloaded": sum(1 for e in entries if e.get("status") == "downloaded"),
        "already_complete": sum(1 for e in entries if e.get("status") == "already-complete"),
        "missing": sum(1 for e in entries if e.get("status") == "missing"),
        "errors": [{"name": e["name"], "error": e["error"]} for e in entries if e.get("error")],
        "incomplete": [e["name"] for e in entries if not e.get("complete")],
        "category_count": manifest["category_count"],
        "total_assets": len(manifest["assets"]),
        "entries": entries,
    }
    rp = pathlib.Path(a.report)
    rp.parent.mkdir(parents=True, exist_ok=True)
    rp.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[3/3] MANIFEST.json + {rp.name} 已写出；类别 {manifest['category_count']} 个，资产 {len(manifest['assets'])} 项")
    return 0 if not report["errors"] and not report["incomplete"] else 1


if __name__ == "__main__":
    sys.exit(main())
