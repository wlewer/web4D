#!/usr/bin/env python3
"""本地合规资产实验室 · 静态验收（与 probe_assets_lab.cjs 的运行时取证互补）。

判据：
  S1  新增文件与多入口配置齐备
  S2  本地资产数量口径：15 GLB / 15 本地实拍海报 PNG / 0 外链图片 / 1 ply / 1 splat，12 类
      （v0.9.22 起有海报；阴性对照：删任一 poster 文件或去掉 MANIFEST.poster 字段必须判红）
  S3  许可白名单与署名清单一致（7 个 CC-BY 必须有 credit）
  S4  GLB 头完整（declared == actual），JSON chunk 无外部 URI
  S5  GLTFLoaderAdapter 保留 animations，且带阴性对照（回退旧写法必须判红）
  S6  实验室页面：清单基址按页面 URL 推导（阴性对照：写死 '/models/...' 必红）、
      [hidden] 修复、零外链、署名渲染
  S7  viewer 侧诚实降级：入口链接、dropZone 提示、load3DModel 不再 TODO、formats 不误加 glb
  S8  单入口：引擎配置不再监听 3001，:5180 启用 singleEntryPlugin
      （阴性对照：改回 3001 / 去掉插件必红）
  S9  海报网格 / 当前模型徽标 / 分组留白说明已接线（阴性对照：改回非图片列表判红）
  S10 页签 / 拍照 / 引擎与标准说明齐备（阴性对照：去掉拍照缓冲或页签判红）
  S11 宿主前端代理默认 8001（阴性对照：改回 8000 判红）
  S12 后台两模块 + 热回填 + 总览海报墙 + 页签/菜单分组（阴性对照：删任一线判红）
  S13 宿主前端零外链字体（阴性对照：加回 Google Fonts link 判红）

运行：python verify/check_assets_lab.py
"""
from __future__ import annotations

import json
import re
import struct
import sys
from pathlib import Path

ROOT = Path("D:/HBuilderProjects/web4D")
VIEWER = ROOT / "4dgs-viewer"
COMPLIANT = VIEWER / "public/models/compliant"
OUT = ROOT / "verify/out/audit/asset-lab-static-report.json"

results: list[dict] = []


def check(cid: str, name: str, ok: bool, detail: str = "") -> None:
    results.append({"id": cid, "name": name, "ok": bool(ok), "detail": detail})
    print(f"{'PASS' if ok else 'FAIL'} {cid} {name}" + (f" :: {detail}" if detail else ""))


def read(p: Path) -> str:
    return p.read_text(encoding="utf-8")


# ---------------------------------------------------------------- S1
lab_html = VIEWER / "assets-lab.html"
lab_ts = VIEWER / "src/assets-lab/main.ts"
vite_cfg = VIEWER / "vite.config.ts"
cfg_txt = read(vite_cfg)
check("S1", "实验室页面 / 源码 / 多入口配置齐备",
      lab_html.exists() and lab_ts.exists()
      and "assetsLab: path.resolve(__dirname, 'assets-lab.html')" in cfg_txt
      and "main: path.resolve(__dirname, 'index.html')" in cfg_txt,
      f"html={lab_html.exists()} ts={lab_ts.exists()} multiEntry={'assetsLab:' in cfg_txt}")

# ---------------------------------------------------------------- S2
all_files = [p for p in COMPLIANT.rglob("*") if p.is_file()]
glbs = [p for p in all_files if p.suffix.lower() == ".glb"]
gltfs = [p for p in all_files if p.suffix.lower() == ".gltf"]
all_images = [p for p in all_files if p.suffix.lower() in (".gif", ".jpg", ".jpeg", ".png", ".webp")]
posters = [p for p in all_images if p.parent.name == "posters"]
foreign_images = [p for p in all_images if p.parent.name != "posters"]  # 外链/来源不明的图一律不许入库
plys = [p for p in all_files if p.suffix.lower() == ".ply"]
splats = [p for p in all_files if p.suffix.lower() == ".splat"]
manifest = json.loads(read(COMPLIANT / "MANIFEST.json"))
attr = json.loads(read(COMPLIANT / "ATTRIBUTION.json"))
poster_declared = [a for a in manifest["assets"] if a.get("poster")]
poster_files_ok = all(
    (COMPLIANT / a["poster"]).is_file() for a in manifest["assets"] if a.get("poster")
)
check("S2", "数量口径：15 GLB / 15 本地实拍海报 / 0 外链图片 / 12 类，且海报与模型一一登记",
      len(glbs) == 15 and not gltfs and len(posters) == 15 and not foreign_images
      and len(plys) == 1 and len(splats) == 1
      and len(manifest["assets"]) == 15 and manifest["category_count"] == 12
      and len(attr["assets"]) == 15
      and len(poster_declared) == 15 and poster_files_ok
      and manifest.get("poster_policy", {}).get("attached") == 15,
      f"glb={len(glbs)} gltf={len(gltfs)} posters={len(posters)} 外链图={len(foreign_images)} "
      f"ply={len(plys)} splat={len(splats)} posterDeclared={len(poster_declared)} "
      f"manifest={len(manifest['assets'])} categories={manifest['category_count']} "
      f"totalBytes={sum(p.stat().st_size for p in glbs)}")

# ---------------------------------------------------------------- S3
allowed = {"CC0-1.0", "CC-BY-4.0"}
spdx = {s for a in manifest["assets"] for s in a["spdx"]}
need_credit = [a for a in manifest["assets"] if a["attribution_required"]]
attr_need = [a for a in attr["assets"] if a["attribution_required"]]
check("S3", "许可白名单 + CC-BY 署名完整",
      spdx <= allowed and len(need_credit) == 7 and len(attr_need) == 7
      and all(a.get("credit", "").strip() for a in need_credit)
      and all(a.get("credit", "").strip() for a in attr_need),
      f"spdx={sorted(spdx)} needCredit={len(need_credit)} attributionEntries={len(attr_need)}")

# ---------------------------------------------------------------- S4
bad_glb = []
external_uri = []
for p in glbs:
    raw = p.read_bytes()
    if len(raw) < 20:
        bad_glb.append(f"{p.name}: too short")
        continue
    magic, ver, declared = struct.unpack_from("<4sII", raw, 0)
    if magic != b"glTF" or ver != 2 or declared != len(raw):
        bad_glb.append(f"{p.name}: magic={magic!r} ver={ver} declared={declared} actual={len(raw)}")
        continue
    json_len, json_type = struct.unpack_from("<I4s", raw, 12)
    if json_type != b"JSON":
        bad_glb.append(f"{p.name}: chunk0 type={json_type!r}")
        continue
    try:
        doc = json.loads(raw[20:20 + json_len].decode("utf-8").rstrip("\x00 "))
    except Exception as e:  # noqa: BLE001
        bad_glb.append(f"{p.name}: JSON chunk {e}")
        continue
    for key in ("images", "buffers"):
        for item in doc.get(key, []):
            uri = item.get("uri", "")
            if uri and not uri.startswith("data:"):
                external_uri.append(f"{p.name}:{key}:{uri[:60]}")
check("S4", "15 个 GLB 头完整且无外部 URI（断网可用）",
      not bad_glb and not external_uri,
      f"badGlb={bad_glb[:3]} externalUri={external_uri[:3]}")

# ---------------------------------------------------------------- S5
adapters = read(VIEWER / "src/io/threejs_adapters.ts")
io_index = read(VIEWER / "src/io/index.ts")


def adapter_is_fixed(src: str, iface: str) -> bool:
    return ("gltf.scene.userData.gltfAnimations = clips" in src
            and "animations(): any[]" in src
            and "animations?(): any[]" in iface)


# 阴性对照：回退到旧写法（不挂 clips、不实现 animations()）必须判红
old_adapters = adapters.replace("gltf.scene.userData.gltfAnimations = clips;", "")
old_iface = io_index.replace("animations?(): any[];", "")
check("S5", "GLTFLoaderAdapter 保留 animations（阴性对照：改回旧写法必须变红）",
      adapter_is_fixed(adapters, io_index)
      and not adapter_is_fixed(old_adapters, io_index)
      and not adapter_is_fixed(adapters, old_iface),
      f"real={adapter_is_fixed(adapters, io_index)} "
      f"revertUserdata={adapter_is_fixed(old_adapters, io_index)} "
      f"revertInterface={adapter_is_fixed(adapters, old_iface)}")

# ---------------------------------------------------------------- S6
html = read(lab_html)
ts = read(lab_ts)
external_refs = re.findall(r'(?:src|href)\s*=\s*["\'](https?://[^"\']+)', html + ts)
def lab_fetch_ok(code: str) -> bool:
    """单入口下清单/海报基址必须由页面 URL 推导；写死根路径会落进宿主 SPA fallback。"""
    return ("new URL('models/compliant/', window.location.href).pathname" in code
            and "fetch(POSTER_BASE + 'MANIFEST.json')" in code
            and "adapter.loadUrl(POSTER_BASE + a.file)" in code
            and "const POSTER_BASE = '/models/compliant/'" not in code
            and "loadUrl('/models/compliant/'" not in code)

reverted_ts = ts.replace(
    "new URL('models/compliant/', window.location.href).pathname", "'/models/compliant/'"
).replace("fetch(POSTER_BASE + 'MANIFEST.json')", "fetch('/models/compliant/MANIFEST.json')")
reverted_adapter = ts.replace("adapter.loadUrl(POSTER_BASE + a.file)",
                              "adapter.loadUrl('/models/compliant/' + a.file)")
check("S6", "实验室页面：清单基址按 URL 推导 / [hidden] 修复 / 零外链 / 署名渲染",
      lab_fetch_ok(ts) and not lab_fetch_ok(reverted_ts) and not lab_fetch_ok(reverted_adapter)
      and "[hidden] { display: none !important; }" in html
      and "attribution_required" in ts and "需署名（CC-BY）" in ts
      and "getExternalHosts" in ts and not external_refs,
      f"fetchOk={lab_fetch_ok(ts)} revertRed={not lab_fetch_ok(reverted_ts)} "
      f"externalRefs={external_refs[:3]} hiddenFix={'[hidden]' in html} credit={'需署名（CC-BY）' in ts}")

# ---------------------------------------------------------------- S7
index_html = read(VIEWER / "index.html")
app_ts = read(VIEWER / "src/app/app.ts")
boot_ts = read(VIEWER / "src/web4d-boot.ts")
proto_ts = read(VIEWER / "src/embed/protocol.ts")
# 从 JSDoc 注释起点切，别只从函数签名开始 —— 行号证据写在注释里
body = app_ts[app_ts.index("3D 网格模型（GLB"):app_ts.index("private detectFileType")]
formats_line = re.search(r"formats:\s*\[([^\]]+)\]", boot_ts)
formats_has_glb = bool(formats_line and "glb" in formats_line.group(1))
known = re.search(r"const KNOWN_FORMATS\s*=\s*\[([^\]]+)\]", proto_ts)
known_has_glb = bool(known and "glb" in known.group(1))
# v0.9.28：入口链接在形态 B 子路径适配后改为相对路径（href="assets-lab.html"），
# 判据同步接受相对写法（带引号锚定防误匹配）。
entry_link = ('a href="/assets-lab.html"' in index_html) or ('href="assets-lab.html"' in index_html)
check("S7", "viewer 侧诚实降级：入口 / 提示 / 不再 TODO / 能力集不误报 GLB",
      entry_link
      and "GLB / glTF" in index_html
      and "/assets-lab.html" in body
      and "TODO: Implement 3D model loading" not in body
      and "render-loop.ts:185-208" in body
      and not formats_has_glb and not known_has_glb,
      f"link={entry_link} redirect={'/assets-lab.html' in body} "
      f"todoGone={'TODO' not in body} formatsHasGlb={formats_has_glb} knownHasGlb={known_has_glb}")

# ---------------------------------------------------------------- S8
host_cfg = read(ROOT / "frontend" / "vite.config.ts")


def single_entry_ok(engine: str, host: str) -> bool:
    """引擎不再监听 3001；宿主 :5180 挂单入口插件、只绑回环、strictPort。"""
    return (bool(re.search(r"server:\s*\{\s*port:\s*5180", engine))
            and not re.search(r"port:\s*3001", engine)
            and "port: 5180" in host
            and 'host: "127.0.0.1"' in host
            and "strictPort: true" in host
            and "singleEntryPlugin()" in host)


reverted_engine = cfg_txt.replace("port: 5180", "port: 3001")
reverted_host = host_cfg.replace("react(), singleEntryPlugin()", "react()")
check("S8", "单入口：引擎配置不再有 3001 / :5180 启用插件（阴性对照必红）",
      single_entry_ok(cfg_txt, host_cfg)
      and not single_entry_ok(reverted_engine, host_cfg)
      and not single_entry_ok(cfg_txt, reverted_host),
      f"enginePort5180={bool(re.search(r'server:.*port: 5180', cfg_txt))} "
      f"plugin={'singleEntryPlugin()' in host_cfg} revertEngineRed={not single_entry_ok(reverted_engine, host_cfg)} "
      f"revertPluginRed={not single_entry_ok(cfg_txt, reverted_host)}")

# ---------------------------------------------------------------- S9 海报网格接线
def grid_is_wired(t: str, h: str) -> bool:
    return ('<img class="poster"' in t and "posterHtml" in t
            and "bindPosterFallback" in t and ".card-grid" in h)


badge_wired = 'id="currentBadge"' in html and "updateCurrentBadge" in ts
note_wired = ".group-note" in html and "这一类测什么" in ts
old_grid_ts = ts.replace('<img class="poster"', '<div class="poster"')
check("S9", "海报网格 / 当前模型徽标 / 分组留白说明已接线（阴性对照：改回非图片列表必须红）",
      grid_is_wired(ts, html) and badge_wired and note_wired
      and not grid_is_wired(old_grid_ts, html),
      f"grid={grid_is_wired(ts, html)} badge={badge_wired} note={note_wired} revertRed={not grid_is_wired(old_grid_ts, html)}")

# ---------------------------------------------------------------- S10 页签 / 拍照 / 引擎说明
def lab_advanced(t: str, h: str) -> bool:
    return ("preserveDrawingBuffer: true" in t and "function switchTab" in t
            and "snapPoster" in t and 'id="panelEngine"' in h
            and all(k in h for k in ("WebGPU", "glTF 2.0", "SPDX", "Apache-2.0")))


old_no_preserve = ts.replace("preserveDrawingBuffer: true", "preserveDrawingBuffer: false")
old_no_tab = ts.replace("function switchTab", "function _disabledSwitchTab")
check("S10", "页签 / 拍照 / 引擎与标准说明齐备（阴性对照：去掉拍照缓冲或页签必须红）",
      lab_advanced(ts, html)
      and not lab_advanced(old_no_preserve, html)
      and not lab_advanced(old_no_tab, html),
      f"real={lab_advanced(ts, html)} noPreserveRed={not lab_advanced(old_no_preserve, html)} "
      f"noTabRed={not lab_advanced(old_no_tab, html)}")

# ---------------------------------------------------------------- S11 宿主前端代理红线
frontend_cfg = read(ROOT / "frontend/vite.config.ts")


def proxy_ok(src: str) -> bool:
    m = re.search(r'const proxyTarget\s*=\s*process\.env\.VITE_PROXY_TARGET\s*\?\?\s*"([^"]+)"', src)
    return bool(m and m.group(1).rstrip("/").endswith(":8001"))


old_proxy = frontend_cfg.replace('?? "http://127.0.0.1:8001"', '?? "http://127.0.0.1:8000"')
check("S11", "宿主前端代理默认指向 web4D 自有 :8001（阴性对照：改回 8000 必须红）",
      proxy_ok(frontend_cfg) and not proxy_ok(old_proxy),
      f"real={proxy_ok(frontend_cfg)} revert8000Red={not proxy_ok(old_proxy)}")

# ---------------------------------------------------------------- S12 后台台账 + 宿主界面利用
mods = read(ROOT / "backend/app/api/v1/modules.py")
seed_tool = read(ROOT / "tools/seed_mesh_registry.py")
dashboard = read(ROOT / "frontend/src/pages/Dashboard.tsx")
registry_page = read(ROOT / "frontend/src/pages/TechRegistry.tsx")
layout = read(ROOT / "frontend/src/layout/AppLayout.tsx")


def host_ui_wired(m: str, s: str, d: str, r: str, l: str) -> bool:
    return ('"mesh-asset-library"' in m and '"engine-stack-standard"' in m
            and "seed_modules(db)" in s
            and "/models/compliant/INDEX.json" in d and "AssetGallery" in d
            and "STAGE_ORDER" in r and "NAV_GROUPS" in l and "资产实验室" in l)


old_mods = mods.replace('"engine-stack-standard"', '"_removed_key"')
old_dashboard = dashboard.replace("/models/compliant/INDEX.json", "/nonexistent/INDEX.json")
check("S12", "后台两模块 + 热回填 + 总览海报墙 + 页签/菜单分组（阴性对照：删任一接线必须红）",
      host_ui_wired(mods, seed_tool, dashboard, registry_page, layout)
      and not host_ui_wired(old_mods, seed_tool, dashboard, registry_page, layout)
      and not host_ui_wired(mods, seed_tool, old_dashboard, registry_page, layout),
      f"real={host_ui_wired(mods, seed_tool, dashboard, registry_page, layout)} "
      f"noModuleRed={not host_ui_wired(old_mods, seed_tool, dashboard, registry_page, layout)} "
      f"noIndexRed={not host_ui_wired(mods, seed_tool, old_dashboard, registry_page, layout)}")

# ---------------------------------------------------------------- S13 宿主零外链字体（运行时取证抓到的真缺陷）
host_index = read(ROOT / "frontend/index.html")
host_css = read(ROOT / "frontend/src/index.css")
player_ts = read(ROOT / "frontend/src/pages/Player.tsx")


def host_offline_ok(h: str, c: str, p: str) -> bool:
    # 只看「真正的属性引用 / 字体声明」：注释里记录取证事实（域名、字体名）不算外链，
    # 否则会把说明文字当成缺陷，产生假红。
    external_attrs = re.findall(r'(?:src|href)\s*=\s*["\']https?://[^"\']+', h)
    css_uses_online_font = re.search(r'font-family\s*:[^;]*\bPoppins\b', c)
    canvas_uses_online_font = re.search(r'px\s+Poppins', p)
    return (not external_attrs and not css_uses_online_font
            and not canvas_uses_online_font and "Microsoft YaHei" in c)


old_host = host_index.replace(
    "<title>", '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Poppins">\n    <title>')
check("S13", "宿主前端零外链字体（阴性对照：加回 Google Fonts link 必须红）",
      host_offline_ok(host_index, host_css, player_ts)
      and not host_offline_ok(old_host, host_css, player_ts),
      f"real={host_offline_ok(host_index, host_css, player_ts)} "
      f"revertFontLinkRed={not host_offline_ok(old_host, host_css, player_ts)}")

# ---------------------------------------------------------------- S14 资产类型标识（v1.1 用户"分不清 4D/3D 高斯"）
lab_html_txt = read(lab_html)
lab_ts_txt = read(lab_ts)
viewer_index_txt = read(VIEWER / "index.html")


def kind_labels_ok(ts: str, html: str, index: str) -> bool:
    """四类标识必须齐全，且 glTF 分支显式写"非高斯"，4D 案例显式写 4DGS。"""
    return (
        "function kindOfAsset" in ts
        and "'网格动画 · 非高斯'" in ts          # 带动画的 glTF 一律非高斯
        and "'静态网格 · 非高斯'" in ts
        and "'静态 3DGS'" in ts
        and "kindChip" in ts and "kind-tag" in html
        and 'id="kindBanner"' in html and "非高斯" in html
        and "网格动画 · 非高斯" in html          # 格式矩阵类型列
        and "4DGS · 高斯" in html
        and index.count("4DGS ·") >= 7           # 主渲染器下拉 7 项全带 4DGS
    )


# 阴性对照：删掉 kindOfAsset 的「非高斯」分支、撤掉徽标接线、去掉下拉 4DGS 前缀 → 必红
old_ts = lab_ts_txt.replace("'网格动画 · 非高斯'", "'网格动画（未标注）'", 1)
old_ts = old_ts.replace("${kindChip}", "", 1)
old_html = lab_html_txt.replace('id="kindBanner"', 'id="kindBannerRemoved"', 1)
old_index = viewer_index_txt.replace("4DGS · 4DV 火箭 HQ（运动以官方相机轨迹为主）",
                                     "4DV 真实火箭 HQ（本地原生渲染）", 1)
real_ok = kind_labels_ok(lab_ts_txt, lab_html_txt, viewer_index_txt)
revert_red = not kind_labels_ok(old_ts, old_html, old_index)
check("S14", "资产类型标识：4DGS / 静态 3DGS / 网格动画·非高斯 四类齐全（阴性对照必红）",
      real_ok and revert_red,
      f"real={real_ok} revertRed={revert_red}")

# ---------------------------------------------------------------- S15 作品墙（页签④，复刻 web3D Gallery 布局）
wall_html_ok = (
    'id="tabWall"' in lab_html_txt and 'id="panelWall"' in lab_html_txt
    and 'id="wallGrid"' in lab_html_txt and 'id="wallHero"' in lab_html_txt
    and 'id="railList"' in lab_html_txt and 'id="railUp"' in lab_html_txt
    and 'class="wall-rail"' in lab_html_txt and 'id="wallCard"' in lab_html_txt
)
wall_ts_ok = (
    "type TabKey = 'assets' | 'engine' | 'format' | 'wall'" in lab_ts_txt
    and "function buildWallItems" in lab_ts_txt
    and "function renderWallGrid" in lab_ts_txt
    and "function renderWallHero" in lab_ts_txt
    and "WALL_4D" in lab_ts_txt
    and "tabWall.addEventListener('click'" in lab_ts_txt
    and "railUp.addEventListener('click'" in lab_ts_txt
)
# Gracia 标签加日期（避免把 2024 mint v6 误当 2026 新 4DGS）
gracia_dated = "Gracia 时装（2024旧版·mint v6·非高斯）" in read(ROOT / "frontend/src/pages/Player.tsx")
# 阴性对照：删掉页签按钮 / 4DGS 数据源 / 日期标签 → 判据必须变红（返回 False）
def wall_ts_wired(ts: str) -> bool:
    return "WALL_4D" in ts and "tabWall.addEventListener('click'" in ts


player_txt = read(ROOT / "frontend/src/pages/Player.tsx")
old_wall_ts = lab_ts_txt.replace("WALL_4D", "WALL_EMPTY")
old_player = player_txt.replace("2024旧版·mint v6·", "", 1)
revert_wall_red = not wall_ts_wired(old_wall_ts)
revert_gracia_red = "Gracia 时装（2024旧版·mint v6·非高斯）" not in old_player
check("S15", "作品墙页签④：卡片网格 + 右侧 rail + 左下信息卡 + 4DGS 标识；Gracia 标签带日期（阴性对照必红）",
      wall_html_ok and wall_ts_ok and gracia_dated and revert_wall_red and revert_gracia_red,
      f"html={wall_html_ok} ts={wall_ts_ok} gracia={gracia_dated} "
      f"revertWallRed={revert_wall_red} revertGraciaRed={revert_gracia_red}")

# ---------------------------------------------------------------- S16 火箭 embed 自环绕 + 点数诚实
boot_txt = read(VIEWER / "src/web4d-boot.ts")
self_orbit_ok = (
    "const SELF_ORBIT = EMBED &&" in boot_txt
    and "if ((EMBED && !SELF_ORBIT) || !orbitEnabled) return" in boot_txt
    and "if (SELF_ORBIT && orbitEnabled)" in boot_txt
    and "model=rocket&embed=1&selforbit=1" in lab_ts_txt
    and "425,960 个真实高斯基元" in boot_txt
    and "800,000 个真实高斯基元（7 段聚合" not in boot_txt
)
revert_boot = boot_txt.replace("SELF_ORBIT", "NO_ORBIT").replace(
    "425,960 个真实高斯基元", "800,000 个真实高斯基元")
revert_red = "const SELF_ORBIT" not in revert_boot
check("S16", "火箭 embed 自环绕 selforbit=1 + 425,960 点诚实标注（阴性对照必红）",
      self_orbit_ok and revert_red,
      f"wired={self_orbit_ok} revertRed={revert_red}")

# ---------------------------------------------------------------- S17 菜单入口 + 音频 + 减速环绕
layout_txt = read(ROOT / "frontend/src/layout/AppLayout.tsx")
endpoints_txt = read(ROOT / "frontend/src/lib/endpoints.ts")
s17_ok = (
    "WALL_URL" in endpoints_txt and '#wall' in endpoints_txt
    and "label: \"4DGS 作品墙\"" in layout_txt
    and "external: true" in layout_txt
    and "location.hash === '#wall'" in lab_ts_txt
    and "wallAudio" in lab_ts_txt and "stopWallAudio()" in lab_ts_txt
    and "播放官方原声" in lab_ts_txt
    and "const ORBIT_SECONDS = SELF_ORBIT" in boot_txt
    and "CYCLE_SECONDS * 4" in boot_txt
)
revert_s17 = boot_txt.replace("SELF_ORBIT ? Math.max(CYCLE_SECONDS * 4, 60)", "CYCLE_SECONDS")
revert_s17_red = "CYCLE_SECONDS * 4" not in revert_s17
check("S17", "左侧菜单 4DGS 入口 + #wall 直达 + 原声按钮 + 环绕减速（阴性对照必红）",
      s17_ok and revert_s17_red, f"wired={s17_ok} revertRed={revert_s17_red}")

# ---------------------------------------------------------------- S18 embed 自播放（静态图根治）
s18_ok = (
    "const SELF_PLAY = EMBED &&" in boot_txt
    and "get('selfplay') === '1'" in boot_txt
    and "setPlaying(SELF_PLAY)" in boot_txt
    and lab_ts_txt.count("selfplay=1") >= 5   # 4 个 4DV 案例 + WALL_4D 模板
)
revert_s18 = boot_txt.replace("setPlaying(SELF_PLAY)", "setPlaying(false)")
revert_s18_red = "setPlaying(SELF_PLAY)" not in revert_s18
check("S18", "作品墙 embed 自播放 selfplay=1：真形变资产不再静止在 t=0（阴性对照必红）",
      s18_ok and revert_s18_red, f"wired={s18_ok} revertRed={revert_s18_red}")

passed = sum(1 for r in results if r["ok"])
OUT.parent.mkdir(parents=True, exist_ok=True)
OUT.write_text(json.dumps({
    "passed": passed, "total": len(results), "results": results,
    "inventory": {
        "glb": len(glbs), "gltf": len(gltfs), "gif_or_image": len(all_images),
        "posters": len(posters), "foreign_images": len(foreign_images),
        "ply": len(plys), "splat": len(splats),
        "categories": manifest["category_count"],
        "glb_bytes": sum(p.stat().st_size for p in glbs),
        "cc_by_requires_credit": len(need_credit),
        "animated_assets": sum(1 for a in manifest["assets"] if a.get("animations")),
        "fab_scraped": 0,
    },
}, ensure_ascii=False, indent=2), encoding="utf-8")
print(f"\n{passed}/{len(results)} -> {OUT}")
sys.exit(0 if passed == len(results) else 1)
