/**
 * web4D 单入口插件 —— 把原先 :3001 / :3002 / :3003 三个独立服务物理并入 :5180 进程。
 *
 * 目标（用户 2026-11-16 要求）：web4D 只监听两个端口
 *   - :5180  唯一对外入口（控制台 + 引擎 + 4DV + Gracia + /api 反代）
 *   - :8001  FastAPI 内部 API（浏览器不直接访问，由 /api、/outputs 代理）
 * 不与同机 web3D 的 8000/5173 争端口，也不再要求用户记住任何其它端口。
 *
 * 三条挂载：
 *   /engine  -> engine 源码，经 middlewareMode 子 Vite 实时编译（不监听端口）
 *   /dv      -> runtime/4dv 静态目录，复刻 serve.cjs 的路由/Range/COOP-COEP/autostart
 *   /gracia  -> runtime/gracia 静态目录，复刻 serve.cjs 的 streaming 协议
 *
 * 关键机制：
 *   1. 子 Vite 设 base:'/engine/'，转换出的模块 import 天然带前缀（已实证），
 *      中间件只需 strip 前缀即可把请求交给子 Vite，无需改写 JS。
 *   2. 原厂页面/importmap 用的是根路径（/viewer/...、/pc/...），响应层统一
 *      给文本资源加挂载前缀；磁盘上的原厂文件零改动，独立 serve.cjs 仍可作为兜底。
 *   3. 4DV 压缩 JS 里硬编码的 http://127.0.0.1:3002 在响应层替换为 /dv，
 *      避免运行时再回连已不存在的 3002 端口。
 *
 * 零产品逻辑改动：本文件只做「服务托管与 URL 改写」，不碰渲染、不碰播放器协议。
 *
 * 插件化（v1.0 规范 §3）：本文件导出两样东西 ——
 *   1. `createWeb4dHostPlugin(options)`：参数化工厂。任何 Vite 宿主（未来的 web3D、
 *      其他控制台）传自己的项目根/挂载名即可把 web4D 引擎整套托管进自己的 origin，
 *      不用改本仓库任何源码。
 *   2. `singleEntryPlugin()`：web4D 仓库自用的默认实例，行为与参数化前逐字节一致。
 *      宿主若不需要自定义，一行 `singleEntryPlugin()` 即可接入。
 */
import fs from "node:fs";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin, ViteDevServer } from "vite";
import { createServer as createViteServer } from "vite";
import { MOUNTS as DEFAULT_MOUNTS } from "../src/lib/endpoints";
import { loadAssetPaths } from "./asset-paths";

export interface Web4dHostPluginOptions {
  /** 仓库根目录；默认 = 本文件上两级（web4D 仓库根）。跨仓库复用时传宿主侧的 web4D 副本根。 */
  projectRoot?: string;
  /** 三个挂载前缀；默认与 frontend/src/lib/endpoints.ts 一致，宿主可换名避免撞自己的路由 */
  mounts?: Partial<typeof DEFAULT_MOUNTS>;
}

type Mounts = Record<keyof typeof DEFAULT_MOUNTS, string>;

/** 宿主可机器发现的能力清单（GET /web4d-manifest.json）。字段只增不删，消费方必须容忍未知字段。 */
function buildManifest(mounts: Mounts, projectRoot: string): Record<string, unknown> {
  // 版本只从真源读取，不在本文件手写第二份：
  //  - engine 版本 = engine/package.json 的 version
  //  - embed 协议版本 = engine/src/embed/protocol.ts 的 PROTOCOL_VERSION（正则取值，避免跨包编译依赖）
  let engineVersion = "unknown";
  let protocolVersion: number | "unknown" = "unknown";
  try {
    engineVersion = JSON.parse(fs.readFileSync(path.join(projectRoot, "engine", "package.json"), "utf8")).version;
  } catch { /* 保持 unknown，宿主必须容忍 */ }
  try {
    const m = fs.readFileSync(path.join(projectRoot, "engine", "src", "embed", "protocol.ts"), "utf8")
      .match(/PROTOCOL_VERSION\s*=\s*(\d+)/);
    if (m) protocolVersion = Number(m[1]);
  } catch { /* 保持 unknown */ }
  return {
    name: "web4d",
    kind: "engine-host",
    engineVersion,
    protocolVersion,
    mounts,
    endpoints: {
      console: "/",
      services: "/services",
      engineHome: `${mounts.engine}/`,
      assetsLab: `${mounts.engine}/assets-lab.html`,
      embedDemo: `${mounts.engine}/embed-demo.html`,
      apiModules: "/api/v1/modules",
    },
    embed: {
      sdk: `${mounts.engine}/dist-sdk/web4d-player.js`,
      sdkDocs: "docs/4DGS插件化与宿主嵌入-v1.0.md",
      brandNamespace: "__web4d",
    },
  };
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".wasm": "application/wasm",
  ".ply": "application/octet-stream",
  ".splat": "application/octet-stream",
  ".4dv": "application/octet-stream",
  ".mint": "application/octet-stream",
  ".sog": "application/octet-stream",
  ".bin": "application/octet-stream",
  ".onnx": "application/octet-stream",
  ".wav": "audio/wav",
  ".webm": "video/webm",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".hdr": "application/octet-stream",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".ico": "image/x-icon",
};

const TEXT_EXT = new Set([".html", ".js", ".mjs", ".css", ".json", ".webmanifest", ".wgsl"]);

/**
 * 4DV 原厂镜像里「被动态 import 但文件没随镜像下载」的 chunk（实测 2 个）。
 * 这不是单入口改造引入的缺口：独立的 :3002 serve.cjs 同样会 404。
 * 返回合法空模块让它静默降级，避免 404 打断播放器初始化；判据里单独标注。
 */
function missingVendorChunks(dvRoot: string): Set<string> {
  const main = path.join(dvRoot, "viewer", "js", "C_3xCDAx.js");
  if (!fs.existsSync(main)) return new Set();
  const text = fs.readFileSync(main, "utf8");
  const names = [...text.matchAll(/import\("\.\/([A-Za-z0-9_-]+\.js)"\)/g)].map((m) => m[1]);
  return new Set(names.filter((n) => !fs.existsSync(path.join(dvRoot, "viewer", "js", n))));
}

/** Gracia SDK 把本地 demo 请求打到根 /api/...，需别名到 /gracia 的托管逻辑 */
const GRACIA_API_ALIASES = [
  "/api/v1/streaming/content/",
  "/api/market/api/v1/demo",
  "/api/sources",
];
/** 4DV 播放器会请求官网的 viewer 配置接口；本地镜像没有，返回合法空配置降级 */
const DV_API_PREFIX = "/api/v1/viewer";

// 与 runtime/4dv/serve.cjs 的 AUTO_SCRIPT 保持一致：自动点「Interact」进入真 3DGS
/**
 * 子 Vite 在 middlewareMode 下仍会注入 HMR 客户端；它连不上 ws（hmr:false 没给端口），
 * 就每分钟 ping http://127.0.0.1:24678/engine/ 一次，Network 里满屏 net::ERR_CONNECTION_REFUSED。
 * 这里用同签名 stub 换掉：保留命名导出与 style 注入，去掉 ws/ping/整页 reload。
 */
const VITE_CLIENT_STUB = `
const hotModules = new Map();
export const injectQuery = (url, query) => url + (url.includes('?') ? '&' : '?') + query;
export const createHotContext = (owner) => {
  let ctx = hotModules.get(owner);
  if (!ctx) {
    ctx = { data: {}, accept() {}, dispose() {}, prune() {}, decline() {}, invalidate() {}, on() {}, off() {}, send() {} };
    hotModules.set(owner, ctx);
  }
  return ctx;
};
export const updateStyle = (id, content) => {
  let el = document.querySelector('style[data-vite-dev-id="' + id + '"]');
  if (!el) {
    el = document.createElement('style');
    el.setAttribute('data-vite-dev-id', id);
    document.head.appendChild(el);
  }
  el.textContent = content;
};
export const removeStyle = (id) => {
  const el = document.querySelector('style[data-vite-dev-id="' + id + '"]');
  if (el) el.remove();
};
export class ErrorOverlay extends HTMLElement {}
`;

const AUTO_SCRIPT = `<script>
(function(){
  function tryClick(){
    var nodes = document.querySelectorAll('button,[role="button"],div,a,span');
    for(var i=0;i<nodes.length;i++){
      var el=nodes[i];
      var t=(el.textContent||'').trim().toLowerCase();
      if(t.indexOf('interact')>=0 && t.length<=20 && el.offsetParent!==null){ el.click(); return true; }
    }
    return false;
  }
  var tries=0;
  var iv=setInterval(function(){ tries++; if(tryClick()||tries>80){ clearInterval(iv); } }, 400);
})();
<\/script>`;

type Req = IncomingMessage;
type Res = ServerResponse;

function decodePath(u: URL): string {
  try {
    return decodeURIComponent(u.pathname);
  } catch {
    return u.pathname;
  }
}

/**
 * 给文本资源里的「根路径引用」加挂载前缀。
 * 命中："/viewer/js/x.js"、'/pc/x.mjs'、url(/x.png)、importmap 里的 "/dist/x.js"
 * 放过：//host（协议相对）、https://...、data:、正则字面量后面的普通文本
 * 仅用于 HTML/CSS/JSON —— 绝不对压缩 JS 做通用替换（会误伤正则字面量）。
 */
function prefixRootPaths(text: string, prefix: string, json = false): string {
  // JSON 额外把逗号算作前导：4DV 的 viewer-*.json 用
  // "/4dgs/x/00.c.ply,/4dgs/x/01.c.ply" 这种逗号分隔列表，只改首个会让后续分片 404。
  // JSON 里不存在正则字面量，加逗号/纯 "/" 的匹配都是安全的。
  // JSON 还需把「逗号+空格」算前导：4DV 的 .4dv 分片列表写成
  // "a.4dv, /4dgs/x/b.4dv, /4dgs/x/c.4dv"，逗号后面有一个空格。
  // 因 lookahead 要求 / 后紧跟字母或引号，"a / b" 之类普通文本不会被改。
  const re = json
    ? /(["'(`,\s])\/(?!\/)(?=[A-Za-z0-9_@.%~-]|["'`])/g
    : /(["'(`])\/(?!\/)(?=[A-Za-z0-9_@.%~-]|["'`])/g;
  return text.replace(re, (_all, quote: string) => `${quote}${prefix}/`);
}

/** 按挂载类型改写文本资源；返回 null 表示这是二进制，不改写 */
// 原厂播放器自带的 PostHog / Web Vitals / 在线字体域名。部署现场断网，
// 这些外链必须收敛到同源 /dv/__noop 空响应，否则既违反零外网硬约束又会刷 404。
// Sentry DSN 形如 https://<key>@o<id>.ingest.us.sentry.io/<project>，
// 所以域名前要允许 @ / % / 数字；PostHog 也有 us. / eu. / app. 多个子域。
const VENDOR_EXTERNAL_HOSTS =
  /https:\/\/[A-Za-z0-9._@%-]*(?:sentry\.io|posthog\.com|pd\.4dv\.ai|fonts\.googleapis\.com|fonts\.gstatic\.com)/g;

function rewriteText(text: string, ext: string, prefix: string, isDv: boolean, origin = ""): string {
  if (ext === ".js" || ext === ".mjs") {
    // 4DV 压缩 JS 的硬编码 host → 同源绝对地址（origin + 挂载前缀）。
    // 必须是绝对地址：原厂在 worker 里对 ply 路径做 new URL(path)，传相对 "/dv/..."
    // 会抛 "Invalid URL" 被静默吞掉 → 加载永远停在 0%（2026-11-18 实测）。
    const base = isDv && origin ? origin + prefix : prefix;
    const local = text.split("http://127.0.0.1:3002").join(base);
    return isDv
      ? local.replace(VENDOR_EXTERNAL_HOSTS, `${prefix}/__noop`)
      : local;
  }
  if (ext === ".json" || ext === ".webmanifest") {
    return prefixRootPaths(
      text.split("http://127.0.0.1:3002").join(prefix).split("http://127.0.0.1:3003").join(prefix),
      prefix,
      true
    );
  }
  return prefixRootPaths(text, prefix);
}

function baseHeaders(ext: string, isolated: boolean): Record<string, string> {
  const h: Record<string, string> = {
    "Content-Type": MIME[ext] || "application/octet-stream",
    "Cache-Control": "no-cache",
    "Access-Control-Allow-Origin": "*",
    "Cross-Origin-Resource-Policy": "cross-origin",
    "Accept-Ranges": "bytes",
  };
  // 4DV 的 wasm 线程依赖跨源隔离，原 serve.cjs 每个响应都带
  if (isolated) {
    h["Cross-Origin-Opener-Policy"] = "same-origin";
    h["Cross-Origin-Embedder-Policy"] = "require-corp";
  }
  return h;
}

function writeWithRange(req: Req, res: Res, buf: Buffer, headers: Record<string, string>, status = 200): void {
  const range = req.headers.range;
  let body = buf;
  let code = status;
  if (range && /^bytes=(\d*)-(\d*)$/.test(range)) {
    const m = range.match(/^bytes=(\d*)-(\d*)$/)!;
    const start = m[1] ? Number(m[1]) : 0;
    const end = m[2] ? Math.min(Number(m[2]), buf.length - 1) : buf.length - 1;
    if (start <= end && start < buf.length) {
      body = buf.subarray(start, end + 1);
      code = 206;
      headers["Content-Range"] = `bytes ${start}-${end}/${buf.length}`;
    }
  }
  headers["Content-Length"] = String(body.length);
  res.writeHead(code, headers);
  if (req.method === "HEAD") return void res.end();
  res.end(body);
}

/** 统一的静态文件响应：文本资源改写后发出，二进制资源按 Range 流式/切块发出 */
function sendFile(
  req: Req,
  res: Res,
  ctx: HostContext,
  file: string,
  prefix: string,
  isolated = false
): void {
  const ext = path.extname(file).toLowerCase();
  const headers = baseHeaders(ext, isolated);
  const isDv = prefix === ctx.mounts.dv;
  if (TEXT_EXT.has(ext)) {
    let text = fs.readFileSync(file, "utf8");
    text = rewriteText(text, ext, prefix, isDv, `http://${req.headers.host || "127.0.0.1:5180"}`);
    if (ext === ".html" && isDv && req.url?.includes("autostart=1")) {
      text = /<\/head>/i.test(text)
        ? text.replace(/<\/head>/i, AUTO_SCRIPT + "</head>")
        : text + AUTO_SCRIPT;
    }
    return writeWithRange(req, res, Buffer.from(text, "utf8"), headers);
  }
  const size = fs.statSync(file).size;
  const range = req.headers.range;
  if (range && /^bytes=(\d*)-(\d*)$/.test(range)) {
    const m = range.match(/^bytes=(\d*)-(\d*)$/)!;
    const start = m[1] ? Number(m[1]) : 0;
    const end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start <= end && start < size) {
      headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
      headers["Content-Length"] = String(end - start + 1);
      res.writeHead(206, headers);
      if (req.method === "HEAD") return void res.end();
      return void fs.createReadStream(file, { start, end }).pipe(res);
    }
  }
  headers["Content-Length"] = String(size);
  res.writeHead(200, headers);
  if (req.method === "HEAD") return void res.end();
  fs.createReadStream(file).pipe(res);
}

function notFound(res: Res, what: string): void {
  res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("404 " + what);
}

function safeJoin(root: string, pathname: string): string | null {
  const file = path.join(root, pathname.replace(/^\/+/, ""));
  return file.startsWith(root) ? file : null;
}

// ---------------------------------------------------------------- 上下文
interface HostContext {
  /** 统一资产根：<repo>/models（3DGS/ 与 4DGS/ 分层） */
  modelsRoot: string;
  mounts: Mounts;
  engineRoot: string;
  dvRoot: string;
  graciaRoot: string;
  publicRoot: string;
  previewsRoot: string;
  missingChunks: Set<string>;
}

// ---------------------------------------------------------------- 4DV
function handleDv(req: Req, res: Res, u: URL, ctx: HostContext): void {
  const p = decodePath(u);
  // 外部遥测域名已改写到这里：脚本类返回空 JS，接口类返回空 JSON，
  // 播放器拿不到分析数据但功能路径不受影响，且完全零外网。
  if (p.startsWith("/__noop")) {
    const isScript = /\.js|web-vitals|autocapture|config\.js|\/static\//.test(p);
    // 这些是 <script src> 的 classic script，绝不能返回 ESM 语法（会抛
    // "Unexpected token 'export'"）；纯注释在 classic / module 下都合法。
    const body = isScript ? "/* web4D local mirror: telemetry disabled */\n" : "{}";
    res.writeHead(200, {
      "Content-Type": isScript ? "text/javascript; charset=utf-8" : "application/json; charset=utf-8",
      "Content-Length": String(Buffer.byteLength(body)),
      "Cache-Control": "no-cache",
    });
    return void res.end(req.method === "HEAD" ? undefined : body);
  }
  const leaf = p.split("/").pop() || "";
  if (ctx.missingChunks.has(leaf)) {
    const body = "export default {};\n";
    res.writeHead(200, {
      "Content-Type": "text/javascript; charset=utf-8",
      "Content-Length": String(Buffer.byteLength(body)),
      "Cache-Control": "no-cache",
    });
    return void res.end(body);
  }
  if (p === "/viewer/sw.js") {
    res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", "Content-Length": "0" });
    return void res.end();
  }
  if (p === "/api/v1/viewer") {
    const demo = u.searchParams.get("showdemo") || "4dv";
    const named = path.join(ctx.dvRoot, "api", "v1", `viewer-${demo}.json`);
    const file = fs.existsSync(named) ? named : path.join(ctx.dvRoot, "api", "v1", "viewer-4dv.json");
    return sendFile(req, res, ctx, file, ctx.mounts.dv, true);
  }
  // 原厂 viewer 用 `?showdemo=4dv` 时会请求 `/api/v1/viewer/dv?platform=1`（不是
  // `/api/v1/viewer?showdemo=4dv`）。此前这条落到下面的空配置分支，导致 demo 列表为空、
  // 页面永远停在 "Drag & drop..." 初始态 —— 作品墙 4DV 案例打不开的真因（2026-11-16 取证）。
  // 让 `dv` 走真实清单，其它未镜像的 <demo> 仍返回空配置避免 404 噪声。
  if (p === "/api/v1/viewer/dv" || p === "/api/v1/viewer/4dv") {
    const file = path.join(ctx.dvRoot, "api", "v1", "viewer-4dv.json");
    if (fs.existsSync(file)) return sendFile(req, res, ctx, file, ctx.mounts.dv, true);
  }
  // /api/v1/viewer/<demo>?<platform> 与 /api/v1/viewer/<demo>/access 是官网接口，
  // 原 :3002 镜像同样 404。这里返回结构一致的空配置，避免控制台 404 噪声。
  if (p.startsWith("/api/v1/viewer/")) {
    const body = JSON.stringify({ code: 0, data: {}, message: "web4D local mirror" });
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": String(Buffer.byteLength(body)),
      "Access-Control-Allow-Origin": "*",
    });
    return void res.end(req.method === "HEAD" ? undefined : body);
  }
  const rel = p === "/" ? "/viewer/index.html" : p;
  let file = safeJoin(ctx.dvRoot, rel);
  if (!file) {
    res.writeHead(403);
    return void res.end("forbidden");
  }
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    // 原厂 JS 的 contentName 从 pathname 推导（`oF()`）：`/viewer/<case>` 才取到 case，
    // 但在单入口下变成 `/dv/viewer/<case>`，会误取 "viewer" 导致 demo 加载不到。
    // 因此支持 `/dv/<case>` 形式（首段非 viewer → oF 取第二段 = case），同样回落到 viewer 首页。
    // 两条路径都保留：旧的 /dv/viewer/<case> 仍可用（只是 contentName 靠 ?content= 显式给）。
    if ((p.startsWith("/viewer") || p === "/" || /^\/[^/]+$/.test(p)) && !path.extname(p)) {
      file = path.join(ctx.dvRoot, "viewer", "index.html");
    } else {
      return notFound(res, p);
    }
  }
  sendFile(req, res, ctx, file, ctx.mounts.dv, true);
}

// ---------------------------------------------------------------- Gracia
function handleGracia(req: Req, res: Res, u: URL, ctx: HostContext): void {
  let p = decodePath(u);
  if (p === "/api/market/api/v1/demo") p = "/demos.json";
  if (p === "/api/sources") {
    res.writeHead(200, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
    return void res.end('{"sources":[]}');
  }
  // 商店整包 mint 资产清单（带本地是否已下载标记），供播放器与作品墙读取
  if (p === "/api/mint-assets") {
    const f = path.join(ctx.graciaRoot, "mint-assets.json");
    let body = '{"items":[]}';
    try {
      const list = JSON.parse(fs.readFileSync(f, "utf8"));
      body = JSON.stringify({
        items: (list as { file: string }[]).map((a) => ({
          ...a,
          downloaded: fs.existsSync(path.join(ctx.graciaRoot, a.file)),
        })),
      });
    } catch { /* 清单缺失时给空数组，不崩 */ }
    res.writeHead(200, {
      "Content-Type": "application/json",
      "Content-Length": String(Buffer.byteLength(body)),
      "Access-Control-Allow-Origin": "*",
    });
    return void res.end(req.method === "HEAD" ? undefined : body);
  }
  // 双语字幕：/gracia/subtitles/* → 宿主 frontend/public/subtitles/*（只读别名）。
  // Gracia 的 HTML 会被 prefixRootPaths 把根路径改写进 /gracia，相对引用天然落到这里。
  if (p.startsWith("/subtitles/")) {
    const f = safeJoin(ctx.publicRoot, p);
    if (f && fs.existsSync(f) && fs.statSync(f).isFile()) {
      return sendFile(req, res, ctx, f, ctx.mounts.gracia, false);
    }
  }
  if (p === "/favicon.ico") {
    res.writeHead(204);
    return void res.end();
  }
  const m = p.match(/^\/api\/v1\/streaming\/content\/([^/]+)(\/header|\/chunks)?$/);
  if (m) {
    const id = m[1];
    const kind = m[2];
    const dir = path.join(ctx.graciaRoot, "stream", id);
    if (kind === "/header") p = `/stream/${id}/header.json`;
    else if (kind === "/chunks") {
      const indexes = (u.searchParams.get("indexes") || "0")
        .split(",")
        .map((s) => s.trim())
        .filter((i) => fs.existsSync(path.join(dir, "chunks", `${i}.bin`)));
      const origin = `http://${req.headers.host || "127.0.0.1:5180"}`;
      const body = JSON.stringify(
        indexes.map((i) => `${origin}${ctx.mounts.gracia}/stream/${id}/chunks/${i}.bin`)
      );
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Content-Length": String(Buffer.byteLength(body)),
        "Access-Control-Allow-Origin": "*",
      });
      return void res.end(req.method === "HEAD" ? undefined : body);
    } else p = `/stream/${id}/metadata.json`;
  }
  if (p === "/") p = "/index.html";
  const file = safeJoin(ctx.graciaRoot, p);
  if (!file || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return notFound(res, p);
  sendFile(req, res, ctx, file, ctx.mounts.gracia);
}

// ---------------------------------------------------------------- 引擎（子 Vite）
function handleEngineHtml(res: Res, ctx: HostContext, file: string): void {
  const html = prefixRootPaths(fs.readFileSync(file, "utf8"), ctx.mounts.engine);
  const buf = Buffer.from(html, "utf8");
  res.writeHead(200, {
    "Content-Type": MIME[".html"],
    "Cache-Control": "no-cache",
    "Content-Length": String(buf.length),
  });
  res.end(buf);
}

/** 解析挂载前缀请求；返回交给子 Vite 的 subPath，或 null 表示未命中挂载 */
/**
 * 统一资产根的兼容映射：旧 URL（/models/sequences/... 等）与裸主文件
 * （/models/real4dgs-*.onnx）继续可用，统一落到 models/{3DGS,4DGS} 分层。
 * 新代码一律生成 /models/4DGS/... 或 /models/3DGS/...，兼容层只读不改写。
 */
const LEGACY_MODEL_PREFIX: Array<[string, string]> = [
  ["/models/sequences/", "/models/4DGS/sequences/"],
  ["/models/visionary/", "/models/4DGS/visionary/"],
  ["/models/4dgs/", "/models/4DGS/container/"],
  ["/models/posters4d/", "/models/4DGS/posters/"],
  ["/models/compliant/", "/models/3DGS/compliant/"],
];
function resolveModelPath(p: string): string {
  for (const [from, to] of LEGACY_MODEL_PREFIX) {
    if (p.startsWith(from)) return to + p.slice(from.length);
  }
  const rest = p.slice("/models/".length);
  if (!rest.includes("/")) return "/models/4DGS/masters/" + rest;
  return p;
}

function matchMount(reqUrl: string, mounts: Mounts): { prefix: string; sub: string } | null {
  for (const prefix of Object.values(mounts)) {
    if (reqUrl === prefix) return { prefix, sub: "/" };
    if (reqUrl.startsWith(prefix + "/") || reqUrl.startsWith(prefix + "?")) {
      const sub = reqUrl.slice(prefix.length) || "/";
      return { prefix, sub: sub.startsWith("/") ? sub : "/" + sub };
    }
  }
  return null;
}

/**
 * 参数化宿主插件工厂（插件化规范 §3 的「同源托管」形态）。
 * 默认参数 = web4D 仓库自身布局；跨仓库复用时只传 projectRoot（必要时换 mounts 名）。
 */
export function createWeb4dHostPlugin(options: Web4dHostPluginOptions = {}): Plugin {
  const mounts: Mounts = { ...DEFAULT_MOUNTS, ...(options.mounts ?? {}) } as Mounts;
  const projectRoot = options.projectRoot ?? path.resolve(__dirname, "..", "..");
  // 构建（vite build）不需要资产目录；sentinel 校验放到 configureServer（仅 dev）。
  const assets = loadAssetPaths(projectRoot, false);
  const ctx: HostContext = {
    mounts,
    engineRoot: path.join(projectRoot, "engine"),
    dvRoot: assets.dv,
    graciaRoot: assets.gracia,
    modelsRoot: assets.models,
    publicRoot: assets.public,
    previewsRoot: assets.previews,
    missingChunks: missingVendorChunks(assets.dv),
  };

  let engineVite: ViteDevServer | null = null;

  return {
    name: "web4d-single-entry",
    async configureServer(server) {
      loadAssetPaths(projectRoot); // dev 启动时严格校验，路径错直接报错
      // Vite 配置热重启会再次进 configureServer，但不会触发 httpServer 的 close。
      // 旧子 Vite（含 watcher）必须显式关闭，否则实例与监听跨重启泄漏
      // （实测表现为 24678 端口 "already in use" 与旧 token 导致客户端 426）。
      if (engineVite) {
        const stale = engineVite;
        engineVite = null;
        try {
          await stale.close();
        } catch { /* 旧实例可能已退出 */ }
      }
      engineVite = await createViteServer({
        root: ctx.engineRoot,
        configFile: false,
        base: mounts.engine + "/",
        appType: "custom",
        // 显式 entries：否则 Vite 会顺着 engine/public/models junction 把
        // models/sources/gracia 下的演示 HTML 当入口扫描，误报 playcanvas 等依赖。
        optimizeDeps: { entries: ["index.html", "assets-lab.html", "embed-demo.html"] },
        // 不能禁用 watch：关掉后改了 engine 源码，子 Vite 仍下发旧编译结果
        // （实测 main.ts 改了但页面还在请求 /models/compliant/... 导致 GLB 解析成 HTML）。
        // 忽略 public/models 下的几百 MB ONNX/GLB，避免 chokidar 无谓开销。
        server: {
          middlewareMode: true,
          hmr: false, // HMR 的 ws 不额外监听端口；改代码后刷新页面即可
          // 关键：只设 hmr:false 不够 —— Vite 7 在 middlewareMode 下仍会给子 Vite
          // 起一个独立的 HMR ws HTTP 服务，默认端口 24678。宿主重启后旧实例的
          // 24678 监听若未释放，新子 Vite 的客户端拿新 token 去连旧 server 会收到
          // 426，然后 vite client「polling for restart」把 /engine 页面变成
          // 1~2 秒一次的重载死循环（实测复现）。ws:false 让它彻底不建 ws server，
          // 客户端连不上就静默等待，页面稳定；改代码后刷新页面即可。
          ws: false,
          watch: { ignored: ['**/node_modules/**', '**/.git/**', '**/public/models/**'] },
        },
        assetsInclude: ["**/*.wgsl", "**/*.ply"],
        resolve: { alias: { "@": path.join(ctx.engineRoot, "src") } },
        logLevel: "warn",
        customLogger: undefined,
      });
      // 子 Vite 不监听端口，随宿主一起退出（close() 内部有未决的 optimizeDeps，不能 await）
      server.httpServer?.once("close", () => { void engineVite?.close(); });

      server.middlewares.use((req: Req, res: Res, next) => {
        const url = req.url || "/";
        const hostBase = `http://${req.headers.host || "127.0.0.1:5180"}`;
        // 宿主侧能力发现端点（插件化规范 §4）：不占挂载名、不受 /api 代理影响
        if (decodePath(new URL(url, hostBase)) === "/web4d-manifest.json") {
          const body = JSON.stringify(buildManifest(mounts, projectRoot));
          res.writeHead(200, {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-cache",
            "Access-Control-Allow-Origin": "*",
          });
          return void res.end(req.method === "HEAD" ? undefined : body);
        }
        // /previews/* 由配置的 previewsRoot 提供（默认 frontend/public/previews）；
        // 不再依赖 Vite public 快照，换目录时前后端一致。
        const previewPath = decodePath(new URL(url, hostBase));
        if (previewPath.startsWith("/previews/")) {
          const pf = safeJoin(ctx.previewsRoot, previewPath.slice("/previews".length));
          if (pf && fs.existsSync(pf) && fs.statSync(pf).isFile()) {
            return sendFile(req, res, ctx, pf, "/previews", false);
          }
          return notFound(res, "preview");
        }
        // Gracia SDK 的本地 demo 接口写死根 /api/...；这些路径不属于后端 API，
        // 必须在 /api 代理之前别名到 /gracia 的托管逻辑，否则会被转发到 8001 变成 404。
        const isGraciaApi = GRACIA_API_ALIASES.some((p) => url === p || url.startsWith(p));
        const isDvApi = url === DV_API_PREFIX || url.startsWith(DV_API_PREFIX + "/") ||
          url.startsWith(DV_API_PREFIX + "?");
        // 原厂 viewer 的场景名来自 location.pathname 首段：/viewer/<case> → <case>。
        // 挂在 /dv/viewer/<case> 下会解析成 "dv"，页面永远停在 "Drag & drop..."（2026-11-18 实测）。
        // 故把根级 /viewer/* 与 /4dgs/* 直接别名到 4DV 镜像；页面内资源仍由响应层
        // 改写为 /dv/...（同一 origin，不产生外链）。
        const isDvRootViewer = url === "/viewer" || url.startsWith("/viewer/") || url.startsWith("/viewer?");
        const isDvRootAssets = url.startsWith("/4dgs/");
        if (isGraciaApi || isDvApi || isDvRootViewer || isDvRootAssets) {
          try {
            return isGraciaApi
              ? handleGracia(req, res, new URL(url, hostBase), ctx)
              : handleDv(req, res, new URL(url, hostBase), ctx);
          } catch (err) {
            res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
            return void res.end(String(err));
          }
        }

        const hit = matchMount(url, mounts);
        if (!hit) return next();

        const u = new URL(hit.sub, hostBase);
        try {
          if (hit.prefix === mounts.dv) return handleDv(req, res, u, ctx);
          if (hit.prefix === mounts.gracia) return handleGracia(req, res, u, ctx);

          // /engine：HTML 自己发（不调 transformIndexHtml，避免二次加前缀），
          // 其余请求 strip 前缀后交给子 Vite 中间件编译/提供 public 资源。
          const p = decodePath(u);
          if (p === "/" || p === "/index.html") {
            return handleEngineHtml(res, ctx, path.join(ctx.engineRoot, "index.html"));
          }
          // public/models 直读磁盘：子 Vite 的 sirv 在启动时快照目录，资产库新转码的
          // ONNX 不重启就 404（2026-11-18 实测）。这里对模型目录绕过快照，支持 Range。
          if (p.startsWith("/models/")) {
            const mf = safeJoin(ctx.modelsRoot, resolveModelPath(p).replace(/^\/models\/?/, ""));
            if (mf && fs.existsSync(mf) && fs.statSync(mf).isFile()) {
              return sendFile(req, res, ctx, mf, mounts.engine, false);
            }
          }
          // appType:'custom' 下子 Vite 不会自动托管 HTML，所有 .html 都得自己发。
          // 只放行 / 与 assets-lab.html 会让 embed-demo.html 404，嵌入协议握手直接超时。
          if (p.endsWith(".html")) {
            const htmlFile = safeJoin(ctx.engineRoot, p);
            if (htmlFile && fs.existsSync(htmlFile) && fs.statSync(htmlFile).isFile()) {
              return handleEngineHtml(res, ctx, htmlFile);
            }
            // public/ 下还有 embed-mock.html 之类的替身页：不要提前 404，
            // 落到下面的子 Vite 中间件，由它的 public 服务原样提供。
          }
          // 子 Vite 会注入 HMR 客户端；hmr:false 下它无处可连，只会每秒 ping 24678。
          // 用同签名 stub 替换（保留 injectQuery/createHotContext/updateStyle）。
          if (p === "/@vite/client") {
            res.writeHead(200, {
              "Content-Type": "text/javascript; charset=utf-8",
              "Cache-Control": "no-store",
            });
            return void res.end(VITE_CLIENT_STUB);
          }
          req.url = hit.sub;
          engineVite!.middlewares(req, res, () => notFound(res, p));
        } catch (err) {
          res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
          res.end(`[web4d single-entry] ${String(err)}`);
        }
      });
    },
  };
}

/** web4D 仓库自用默认实例：行为与参数化改造前逐字节一致 */
export function singleEntryPlugin(): Plugin {
  return createWeb4dHostPlugin();
}
