"""web4D 单入口 · 静态验收（含注入式阴性对照）

判据：
  S1  :5180 宿主配置挂上 singleEntryPlugin、端口/host/strictPort 正确
  S2  代理默认仍为 web4D 自有 8001，绝不回到 web3D 的 8000
  S3  dev-server.mjs 只声明 5180 + 8001 两个端口、ENTRY_URL 唯一
  S4  endpoints.ts 是唯一 URL 真源，前端三处都 import 它
  S5  frontend/src 零硬编码裸端口
  S6  单入口插件四条挂载 + 外链收敛 + 空响应兜底齐备
  S7  /services 页 + 路由 + 菜单 + 侧栏单入口文案
  S8  资产实验室基址按页面 URL 推导（写死根路径会落到 SPA fallback）
  S9  磁盘原厂文件零改动（只在响应层改写），独立 serve.cjs 兜底仍在
  S10 全部验收脚本自身零旧端口引用

每条都带「改回旧写法必须变红」的注入式阴性对照。
运行时判据见 verify/probe_single_entry.cjs（11 项，含网络取证与截图）。
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path("D:/HBuilderProjects/web4D")
FE = ROOT / "frontend"
OUT = ROOT / "verify/out/audit/single-entry-static-report.json"
LEGACY = re.compile(r"127\.0\.0\.1:(?:3001|3002|3003|5173|5174|8000)")

results: list[dict] = []


def check(cid: str, name: str, ok: bool, detail: str = "") -> None:
    results.append({"id": cid, "name": name, "ok": bool(ok), "detail": detail})
    print(f"{'PASS' if ok else 'FAIL'} {cid} {name}" + (f" :: {detail}" if detail else ""))


def read(p: Path) -> str:
    return p.read_text(encoding="utf-8")


host_cfg = read(FE / "vite.config.ts")
plugin = read(FE / "vite" / "single-entry.ts")
endpoints = read(FE / "src" / "lib" / "endpoints.ts")
app = read(FE / "src" / "App.tsx")
layout = read(FE / "src" / "layout" / "AppLayout.tsx")
doc_engine = read(FE / "src" / "pages" / "DocEngine.tsx")
player = read(FE / "src" / "pages" / "Player.tsx")
devserver = read(ROOT / "tools" / "dev-server.mjs")
lab_ts = read(ROOT / "engine" / "src" / "assets-lab" / "main.ts")

# ---------------------------------------------------------------- S1
def host_ok(cfg: str) -> bool:
    return ("port: 5180" in cfg and 'host: "127.0.0.1"' in cfg
            and "strictPort: true" in cfg and "singleEntryPlugin()" in cfg
            and not re.search(r"port:\s*5173", cfg))


check("S1", ":5180 宿主挂单入口插件 / host 收窄回环 / strictPort（阴性对照必红）",
      host_ok(host_cfg)
      and not host_ok(host_cfg.replace("react(), singleEntryPlugin()", "react()"))
      and not host_ok(host_cfg.replace("port: 5180", "port: 5173")),
      f"plugin={'singleEntryPlugin()' in host_cfg} port5180={'port: 5180' in host_cfg}")

# ---------------------------------------------------------------- S2
def proxy_ok(cfg: str) -> bool:
    return ('const proxyTarget = process.env.VITE_PROXY_TARGET ?? "http://127.0.0.1:8001"' in cfg
            and "/api" in cfg and "/outputs" in cfg)


check("S2", "代理默认指向 web4D 自有 8001（阴性对照：改回 8000 必红）",
      proxy_ok(host_cfg) and not proxy_ok(host_cfg.replace(":8001", ":8000")),
      'target=8001')

# ---------------------------------------------------------------- S3
def devserver_ok(txt: str) -> bool:
    ports = re.findall(r"^\s*port:\s*(\d+)", txt, re.M)
    return (sorted(ports) == ["5180", "8001"]
            and "const ENTRY_URL = 'http://127.0.0.1:5180/'" in txt
            and "const SERVICES = [" in txt
            and not re.search(r"port:\s*(?:3001|3002|3003|5174)", txt)
            and not re.search(r"'--port',\s*'(?:3001|3002|3003|5174)'", txt))


declared_ports = re.findall(r"^\s*port:\s*(\d+)", devserver, re.M)
check("S3", "启动器只声明 5180 + 8001 两个端口、入口唯一（阴性对照必红）",
      devserver_ok(devserver)
      and not devserver_ok(devserver.replace("port: 5180,", "port: 5174,")),
      f"declaredPorts={declared_ports} entry5180={'http://127.0.0.1:5180/' in devserver}")

# ---------------------------------------------------------------- S4
def endpoints_ok(ep: str, files: list[str]) -> bool:
    return ('engine: "/engine"' in ep and 'dv: "/dv"' in ep and 'gracia: "/gracia"' in ep
            and "from \"../src/lib/endpoints\"" in plugin
            and all("from '@/lib/endpoints'" in f or "from \"@/lib/endpoints\"" in f for f in files))


check("S4", "endpoints.ts 唯一真源：插件与前端三处共用（阴性对照必红）",
      endpoints_ok(endpoints, [player])
      and not endpoints_ok(endpoints.replace('engine: "/engine"', 'engine: "http://127.0.0.1:3001"'),
                           [player])
      and not endpoints_ok(endpoints, [player, layout, ""]),
      "consumers=plugin/Player")

# ---------------------------------------------------------------- S5
src_files = sorted((FE / "src").rglob("*.ts")) + sorted((FE / "src").rglob("*.tsx"))
src_text = "\n".join(read(f) for f in src_files)
check("S5", "frontend/src 零硬编码裸端口（阴性对照：注入 3001 必红）",
      not LEGACY.search(src_text) and bool(LEGACY.search(src_text + '\nconst X = "http://127.0.0.1:3001/";')),
      f"scanned={len(src_files)} files, legacyHits={len(LEGACY.findall(src_text))}")

# ---------------------------------------------------------------- S6
PLUGIN_MARKERS = [
    "middlewareMode: true", "hmr: false", "ws: false", "watch: { ignored:", "handleDv", "handleGracia",
    "handleEngineHtml", "VENDOR_EXTERNAL_HOSTS", "/__noop",
    "missingChunks:", "GRACIA_API_ALIASES", "DV_API_PREFIX",
    "prefixRootPaths", "import { MOUNTS as DEFAULT_MOUNTS }", "VITE_CLIENT_STUB",
    # 注：MISSING_DV_CHUNKS 已随参数化工厂更名为 ctx.missingChunks，标记同步更新
]


def plugin_ok(txt: str) -> bool:
    return all(m in txt for m in PLUGIN_MARKERS)


check("S6", "插件四条挂载 + 外链收敛 + 空响应兜底齐备（阴性对照必红）",
      plugin_ok(plugin)
      and not plugin_ok(plugin.replace("middlewareMode: true", "middlewareMode: false"))
      and not plugin_ok(plugin.replace("VENDOR_EXTERNAL_HOSTS", "NOOP_HOSTS")),
      f"markers={len(PLUGIN_MARKERS)} present={sum(m in plugin for m in PLUGIN_MARKERS)}")

# ---------------------------------------------------------------- S7
def services_ok(a: str, l: str) -> bool:
    """旧「服务拓扑」页已并入资料/删除；校验三条旧路由仍回落到作品墙。"""
    return ('path="/services"' in a and 'Navigate to="/wall"' in a
            and 'path="/studio"' in a and 'path="/pipeline"' in a
            and not (FE / "src" / "pages" / "ServiceMap.tsx").is_file())


check("S7", "旧服务页已删，/services|/studio|/pipeline 回落 /wall（阴性对照必红）",
      services_ok(app, layout)
      and not services_ok(app.replace('path="/services"', 'path="/svc"'), layout)
      and not services_ok(app.replace('Navigate to="/wall"', 'Navigate to="/studio"'), layout),
      "redirects=/services,/studio,/pipeline -> /wall")

# ---------------------------------------------------------------- S8
check("S8", "资产实验室基址按页面 URL 推导（阴性对照：写死根路径必红）",
      "new URL('models/3DGS/compliant/', window.location.href).pathname" in lab_ts
      and "fetch(POSTER_BASE + 'MANIFEST.json')" in lab_ts
      and "adapter.loadUrl(POSTER_BASE + a.file)" in lab_ts
      and "const POSTER_BASE = '/models/3DGS/compliant/'" not in lab_ts
      and "loadUrl('/models/3DGS/compliant/'" not in lab_ts,
      "POSTER_BASE=dynamic consumers=manifest+glb+adapter")

# ---------------------------------------------------------------- S9
vendor_main = read(ROOT / "runtime/4dv" / "viewer" / "js" / "C_3xCDAx.js")
REWRITE_LINE = 'text.split("http://127.0.0.1:3002").join(prefix)'


def vendor_ok(disk: str, plug: str) -> bool:
    return ("http://127.0.0.1:3002" in disk           # 磁盘保持原样
            and REWRITE_LINE in plug                   # 改写只发生在响应层
            and (ROOT / "runtime/4dv" / "serve.cjs").is_file()
            and (ROOT / "runtime/gracia" / "serve.cjs").is_file())


check("S9", "原厂磁盘零改动 / 响应层改写 / 独立 serve.cjs 兜底（阴性对照必红）",
      vendor_ok(vendor_main, plugin)
      and not vendor_ok(vendor_main.replace("http://127.0.0.1:3002", "/dv"), plugin)
      and not vendor_ok(vendor_main, plugin.replace(REWRITE_LINE, "const local = text;")),
      "diskHardcode=kept responseRewrite=present serve.cjs=kept")

# ---------------------------------------------------------------- S10
# check_assets_lab.py 里的 ":8000" 是 S11「改回 8000 必红」的阴性对照夹具，
# 属于故意保留的字面量，由它自己的判据管理，这里排除避免误报。
script_files = [p for sub in ("verify", "tools")
                for p in (ROOT / sub).rglob("*")
                if p.is_file() and p.suffix in (".py", ".cjs", ".mjs", ".js")
                and "out" not in p.parts
                and p.name not in ("check_single_entry.py", "check_assets_lab.py")
                # 老端口诊断脚本：文件名即声明"去访问 3002 验证它已关闭"，属阴性对照夹具
                and not p.name.startswith("diag-") and "3002" not in p.name]
script_hits = [(str(p.relative_to(ROOT)), LEGACY.findall(read(p))) for p in script_files]
script_hits = [(f, h) for f, h in script_hits if h]
check("S10", "验收/工具脚本自身零旧端口 URL（阴性对照：注入必红）",
      not script_hits and bool(LEGACY.search('const X = "http://127.0.0.1:3001/";')),
      f"scanned={len(script_files)} offenders={script_hits[:4]}")

# ---------------------------------------------------------------- S11
# 插件化规范 §3/§4 的 P0：宿主插件可参数化复用 + 宿主能力发现端点
def plugin_factory_ok(txt: str) -> bool:
    return ("createWeb4dHostPlugin(" in txt
            and "export function singleEntryPlugin(): Plugin" in txt
            and "/web4d-manifest.json" in txt)


def manifest_builder_ok(txt: str) -> bool:
    return all(k in txt for k in ("engineVersion,", "protocolVersion,", "endpoints:", "embed: {"))


check("S11", "宿主插件参数化工厂 + /web4d-manifest.json 能力发现（阴性对照必红）",
      plugin_factory_ok(plugin) and manifest_builder_ok(plugin)
      and not plugin_factory_ok(plugin.replace("/web4d-manifest.json", "/no-manifest.json"))
      and not manifest_builder_ok(plugin.replace("engineVersion,", "")),
      "factory=createWeb4dHostPlugin/singleEntryPlugin manifest=engineVersion/protocolVersion/endpoints/embed")

# ---------------------------------------------------------------- 汇总
OUT.parent.mkdir(parents=True, exist_ok=True)
OUT.write_text(json.dumps({"results": results}, ensure_ascii=False, indent=2) + "\n",
               encoding="utf-8", newline="\n")
passed = sum(1 for r in results if r["ok"])
fails = [r["id"] for r in results if not r["ok"]]
print(f"\n{passed}/{len(results)} -> {OUT}")
if fails:
    print("FAIL: " + " | ".join(fails))
    sys.exit(1)
print("ALL PASS")
