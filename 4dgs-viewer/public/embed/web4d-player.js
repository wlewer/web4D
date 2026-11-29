/*! web4D 4DGS Player SDK · brand d642a93e514ebf10b22d8d920cbc934d · 与 .4dgs 容器 BRND section 同源 */
const PROTOCOL_VERSION = 1;
const BRAND_ID = "d642a93e514ebf10b22d8d920cbc934d";
const NAMESPACE = "__web4d";
const ERROR_CODES = [
  "E_NO_WEBGPU",
  "E_ASSET_FETCH",
  "E_ASSET_PARSE",
  "E_VERSION",
  "E_UNSUPPORTED",
  "E_TIMEOUT",
  "E_DISPOSED",
  "E_SNAPSHOT_BLANK",
  "E_BAD_COMMAND"
];
const ERROR_TEXT = {
  E_NO_WEBGPU: "当前浏览器/GPU 不支持 WebGPU（需要 Chrome/Edge 113+ 且 shader-f16）",
  E_ASSET_FETCH: "4D 资产下载失败（URL / CORS / 签名过期）",
  E_ASSET_PARSE: "4D 资产解析失败（文件损坏或格式不符）",
  E_VERSION: "嵌入协议版本不匹配",
  E_UNSUPPORTED: "该能力/格式不受支持",
  E_TIMEOUT: "等待播放器响应超时",
  E_DISPOSED: "播放器已销毁",
  E_SNAPSHOT_BLANK: "截图取到空帧（WebGPU 交换链已清空）",
  E_BAD_COMMAND: "宿主发来的命令结构非法"
};
function describeErrorCode(code) {
  return ERROR_TEXT[code] ?? code;
}
function isErrorCode(x) {
  return typeof x === "string" && ERROR_CODES.includes(x);
}
const FIX_KEYS = ["auto", "none", "flipY", "flipZ", "rotx180"];
const ROTATION_PRESETS = ["base", "x180", "y180", "z180"];
function isFixKey(x) {
  return typeof x === "string" && FIX_KEYS.includes(x);
}
function isRotationPreset(x) {
  return typeof x === "string" && ROTATION_PRESETS.includes(x);
}
const fail = (reason) => ({ ok: false, reason });
function isPlainObject(x) {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}
function isFiniteNumber(x) {
  return typeof x === "number" && Number.isFinite(x);
}
const ACK_REQUIRED = {
  hello: true,
  ping: false,
  frame: false,
  seek: true,
  play: true,
  pause: true,
  setView: true,
  resetView: true,
  setRotation: true,
  resize: false,
  snapshot: true,
  dispose: true
};
function isAckRequired(type) {
  return ACK_REQUIRED[type] === true;
}
const HOST_TYPES = [
  "hello",
  "ping",
  "frame",
  "seek",
  "play",
  "pause",
  "setView",
  "resetView",
  "setRotation",
  "resize",
  "snapshot",
  "dispose"
];
function validateHostCommand(raw) {
  if (!isPlainObject(raw)) return fail("not an object");
  if (raw[NAMESPACE] !== "host") return fail("namespace is not host");
  const v = raw.v === void 0 ? PROTOCOL_VERSION : raw.v;
  if (!isFiniteNumber(v)) return fail("missing numeric v");
  const type = raw.type;
  if (typeof type !== "string" || !HOST_TYPES.includes(type)) {
    return fail(`unknown type: ${String(type)}`);
  }
  const requestId = raw.requestId;
  if (isAckRequired(type)) {
    if (typeof requestId !== "string" || requestId.length === 0 || requestId.length > 128) {
      return fail(`${type} requires requestId (1..128 chars)`);
    }
  }
  const rid = typeof requestId === "string" ? requestId : "";
  switch (type) {
    case "hello": {
      const supports = Array.isArray(raw.supports) ? raw.supports.filter(isFiniteNumber).slice(0, 8) : void 0;
      const msg = { __web4d: "host", v, type: "hello", requestId: rid };
      if (typeof raw.host === "string") msg.host = raw.host.slice(0, 64);
      if (supports && supports.length) msg.supports = supports;
      return { ok: true, value: msg };
    }
    case "ping":
      return { ok: true, value: { __web4d: "host", v, type: "ping" } };
    case "frame": {
      if (!isFiniteNumber(raw.t)) return fail("frame requires numeric t");
      const msg = { __web4d: "host", v, type: "frame", t: raw.t };
      if (isFiniteNumber(raw.view)) msg.view = raw.view;
      if (typeof raw.playing === "boolean") msg.playing = raw.playing;
      return { ok: true, value: msg };
    }
    case "seek": {
      if (!isFiniteNumber(raw.t)) return fail("seek requires numeric t");
      return { ok: true, value: { __web4d: "host", v, type: "seek", t: raw.t, requestId: rid } };
    }
    case "play":
      return { ok: true, value: { __web4d: "host", v, type: "play", requestId: rid } };
    case "pause":
      return { ok: true, value: { __web4d: "host", v, type: "pause", requestId: rid } };
    case "setView": {
      if (!isFiniteNumber(raw.view)) return fail("setView requires numeric view");
      return { ok: true, value: { __web4d: "host", v, type: "setView", view: raw.view, requestId: rid } };
    }
    case "resetView":
      return { ok: true, value: { __web4d: "host", v, type: "resetView", requestId: rid } };
    case "setRotation": {
      if (!isRotationPreset(raw.preset)) return fail("setRotation requires a known preset");
      return { ok: true, value: { __web4d: "host", v, type: "setRotation", preset: raw.preset, requestId: rid } };
    }
    case "resize": {
      if (!isFiniteNumber(raw.width) || !isFiniteNumber(raw.height)) {
        return fail("resize requires numeric width/height");
      }
      const msg = {
        __web4d: "host",
        v,
        type: "resize",
        width: Math.max(1, raw.width),
        height: Math.max(1, raw.height)
      };
      if (isFiniteNumber(raw.dpr) && raw.dpr > 0) msg.dpr = raw.dpr;
      return { ok: true, value: msg };
    }
    case "snapshot": {
      const msg = { __web4d: "host", v, type: "snapshot", requestId: rid };
      if (isFiniteNumber(raw.scale)) msg.scale = Math.min(1, Math.max(0.05, raw.scale));
      return { ok: true, value: msg };
    }
    case "dispose":
      return { ok: true, value: { __web4d: "host", v, type: "dispose", requestId: rid } };
    default:
      return fail(`unhandled type: ${type}`);
  }
}
const VIEWER_TYPES = [
  "capabilities",
  "ready",
  "progress",
  "ack",
  "error",
  "time",
  "stats",
  "warn",
  "disposed"
];
function validateViewerEvent(raw) {
  if (!isPlainObject(raw)) return fail("not an object");
  if (raw[NAMESPACE] !== "viewer") return fail("namespace is not viewer");
  if (!isFiniteNumber(raw.v)) return fail("missing numeric v");
  const type = raw.type;
  if (typeof type !== "string" || !VIEWER_TYPES.includes(type)) {
    return fail(`unknown event type: ${String(type)}`);
  }
  const v = raw.v;
  switch (type) {
    case "capabilities": {
      if (typeof raw.requestId !== "string") return fail("capabilities requires requestId");
      const caps = validateCapabilities(raw.capabilities);
      if (!caps) return fail("capabilities payload invalid");
      return { ok: true, value: { __web4d: "viewer", v, type: "capabilities", requestId: raw.requestId, capabilities: caps } };
    }
    case "ready": {
      const asset = validateAssetInfo(raw.asset);
      if (!asset) return fail("ready requires valid asset");
      if (!isFiniteNumber(raw.pointCount) || raw.pointCount < 0) return fail("ready requires pointCount");
      return { ok: true, value: { __web4d: "viewer", v, type: "ready", asset, pointCount: raw.pointCount } };
    }
    case "progress": {
      if (!isFiniteNumber(raw.ratio)) return fail("progress requires ratio");
      const phase = typeof raw.phase === "string" ? raw.phase : "init";
      const known = ["init", "download", "infer", "attach", "done"];
      const out = {
        __web4d: "viewer",
        v,
        type: "progress",
        phase: known.includes(phase) ? phase : "init",
        ratio: Math.min(1, Math.max(0, raw.ratio))
      };
      if (typeof raw.message === "string") out.message = raw.message.slice(0, 200);
      return { ok: true, value: out };
    }
    case "ack": {
      if (typeof raw.requestId !== "string") return fail("ack requires requestId");
      return { ok: true, value: { __web4d: "viewer", v, type: "ack", requestId: raw.requestId, result: raw.result } };
    }
    case "error": {
      if (!isErrorCode(raw.code)) return fail("error requires a known code");
      const out = {
        __web4d: "viewer",
        v,
        type: "error",
        code: raw.code,
        message: typeof raw.message === "string" ? raw.message.slice(0, 500) : describeErrorCode(raw.code)
      };
      if (typeof raw.requestId === "string") out.requestId = raw.requestId;
      return { ok: true, value: out };
    }
    case "time": {
      if (!isFiniteNumber(raw.t)) return fail("time requires numeric t");
      return { ok: true, value: { __web4d: "viewer", v, type: "time", t: raw.t } };
    }
    case "stats": {
      if (!isFiniteNumber(raw.fps)) return fail("stats requires fps");
      const out = { __web4d: "viewer", v, type: "stats", fps: raw.fps };
      if (isFiniteNumber(raw.activePoints)) out.activePoints = raw.activePoints;
      return { ok: true, value: out };
    }
    case "warn":
      return {
        ok: true,
        value: {
          __web4d: "viewer",
          v,
          type: "warn",
          message: typeof raw.message === "string" ? raw.message.slice(0, 500) : ""
        }
      };
    case "disposed":
      return { ok: true, value: { __web4d: "viewer", v, type: "disposed" } };
    default:
      return fail(`unhandled event type: ${type}`);
  }
}
const KNOWN_FORMATS = ["4dgs", "onnx", "ftgs.ply", "ply", "spz", "splat", "sog"];
function validateCapabilities(raw) {
  if (!isPlainObject(raw)) return null;
  if (!isFiniteNumber(raw.protocolVersion)) return null;
  const bool = (x) => x === true;
  const formats = Array.isArray(raw.formats) ? raw.formats.filter((f) => typeof f === "string" && KNOWN_FORMATS.includes(f)) : [];
  return {
    protocolVersion: raw.protocolVersion,
    viewer: typeof raw.viewer === "string" ? raw.viewer : "unknown",
    webgpu: bool(raw.webgpu),
    native4d: bool(raw.native4d),
    cameraControl: bool(raw.cameraControl),
    snapshot: bool(raw.snapshot),
    formats,
    rotation: bool(raw.rotation),
    originPolicy: raw.originPolicy === "open" ? "open" : "locked",
    // 缺省时给空串而不是 BRAND_ID：宿主必须能区分「对方没说」与「对方说了同一个」，
    // 偷偷填默认值会让「连到别人的播放器」看起来也像正版。
    brand: typeof raw.brand === "string" ? raw.brand : ""
  };
}
function validateAssetInfo(raw) {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.main !== "string" || !raw.main) return null;
  if (!isFiniteNumber(raw.duration) || raw.duration <= 0) return null;
  const backend = raw.backend === "native4d" ? "native4d" : "static";
  const out = {
    main: raw.main,
    duration: raw.duration,
    name: typeof raw.name === "string" ? raw.name : raw.main.split("/").pop() ?? "asset",
    backend
  };
  if (typeof raw.motion === "string" && raw.motion) out.motion = raw.motion;
  return out;
}
function normalizeTime(t) {
  if (!Number.isFinite(t)) return 0;
  return (t % 1 + 1) % 1;
}
function clampView(v) {
  if (!Number.isFinite(v)) return 0;
  return Math.min(1, Math.max(0, v));
}
function timeToSeconds(t, duration) {
  return normalizeTime(t) * (Number.isFinite(duration) && duration > 0 ? duration : 1);
}
function isVersionCompatible(v) {
  return v === PROTOCOL_VERSION;
}
function buildViewerUrl(base, opts) {
  const url = new URL(base, typeof location !== "undefined" ? location.href : "http://localhost/");
  const q = url.searchParams;
  q.set("embed", "1");
  q.set("asset", opts.asset);
  if (opts.motion) q.set("motion", opts.motion);
  q.set("duration", String(opts.duration));
  if (opts.fix) q.set("fix", opts.fix);
  if (opts.hostOrigin) q.set("hostOrigin", opts.hostOrigin);
  return url.toString();
}
class Web4DError extends Error {
  code;
  detail;
  constructor(code, message, detail) {
    super(message);
    this.name = "Web4DError";
    this.code = code;
    this.detail = detail;
  }
}
let reqSeq = 0;
const nextRequestId = (label) => `${label}-${++reqSeq}-${Date.now().toString(36)}`;
function defaultViewerUrl() {
  if (typeof location === "undefined") return "/";
  return new URL("/", location.href).toString();
}
function originOf(url) {
  try {
    const base = typeof location !== "undefined" ? location.href : void 0;
    return new URL(url, base).origin;
  } catch {
    return void 0;
  }
}
class Web4DPlayer {
  opts;
  iframe;
  ownsIframe;
  /** 播放器部署地址；换资产重新导航时要用同一个基址 */
  viewerUrl;
  viewerOrigin;
  allowedOrigins;
  state = "idle";
  caps = null;
  asset = null;
  pointCount = 0;
  lastError = null;
  listeners = /* @__PURE__ */ new Map();
  pending = /* @__PURE__ */ new Map();
  // 宿主时钟
  t = 0;
  playing = false;
  view;
  rafId = 0;
  lastTs = 0;
  speed;
  loop;
  connected = null;
  connectWaiter = null;
  connectTimer = null;
  disposed = false;
  constructor(opts) {
    this.opts = {
      asset: opts.asset,
      timeoutMs: opts.timeoutMs ?? 2e4,
      speed: opts.speed ?? 1,
      loop: opts.loop ?? true,
      hostName: opts.hostName ?? "host"
    };
    this.speed = this.opts.speed;
    this.loop = this.opts.loop;
    const base = opts.viewerUrl ?? defaultViewerUrl();
    this.viewerUrl = base;
    this.viewerOrigin = originOf(base) ?? "*";
    this.allowedOrigins = opts.allowedOrigins ?? (this.viewerOrigin === "*" ? ["*"] : [this.viewerOrigin]);
    if (opts.iframe) {
      this.iframe = opts.iframe;
      this.ownsIframe = false;
    } else {
      if (!opts.container) throw new Error("Web4DPlayer: 需要 container 或 iframe");
      this.iframe = document.createElement("iframe");
      this.ownsIframe = true;
      this.iframe.title = "web4D 4D 高斯播放器";
      this.iframe.setAttribute("allowfullscreen", "");
      this.iframe.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
      this.iframe.style.cssText = [
        "display:block",
        "width:100%",
        "height:100%",
        "border:0",
        "background:#08090d",
        "color-scheme:dark"
      ].join(";");
      opts.container.appendChild(this.iframe);
    }
    window.addEventListener("message", this.onMessage);
  }
  // -------------------------------------------------------------------------
  // 生命周期
  // -------------------------------------------------------------------------
  /** 创建并等到「资产已加载完、可以出画」。失败时抛 `Web4DError`（带 code） */
  static create(opts) {
    const p = new Web4DPlayer(opts);
    return p.connect();
  }
  /** 重新握手 / 加载（换资产也走它）。幂等：已连接则直接返回 */
  connect() {
    if (this.disposed) return Promise.reject(new Web4DError("E_DISPOSED", "播放器已销毁"));
    if (this.connected) return this.connected;
    this.connected = new Promise((resolve, reject) => {
      this.connectWaiter = { resolve, reject };
    });
    this.setState("connecting");
    const url = buildViewerUrl(this.viewerUrl, {
      asset: this.opts.asset.main,
      motion: this.opts.asset.motion,
      duration: this.opts.asset.duration,
      fix: this.opts.asset.fix,
      hostOrigin: this.hostOrigin()
    });
    this.iframe.src = url;
    const sendHello = () => this.sendHello();
    this.iframe.addEventListener("load", sendHello, { once: true });
    if (this.iframe.contentWindow && this.iframe.src) {
      setTimeout(sendHello, 300);
    }
    const timer = setTimeout(() => {
      if (!this.caps) {
        this.fail(new Web4DError("E_TIMEOUT", `等待播放器握手超时（${this.opts.timeoutMs}ms）：${url}`));
      }
    }, this.opts.timeoutMs);
    this.connectTimer = timer;
    return this.connected;
  }
  /** 换资产：整页重载播放器，等到新资产 ready 才 resolve（调用方看不到重载） */
  async load(asset) {
    this.assertAlive();
    this.opts.asset = asset;
    this.t = 0;
    this.stopClock();
    this.playing = false;
    this.connected = null;
    this.asset = null;
    this.pointCount = 0;
    await this.connect();
    if (!this.asset) throw new Web4DError("E_ASSET_PARSE", "资产加载完成但没有拿到资产信息");
    return { asset: this.asset, pointCount: this.pointCount };
  }
  dispose() {
    if (this.disposed) return;
    this.stopClock();
    this.post({ type: "dispose", requestId: nextRequestId("dispose") });
    this.disposed = true;
    this.rejectAll(new Web4DError("E_DISPOSED", "播放器已销毁"));
    window.removeEventListener("message", this.onMessage);
    if (this.connectTimer) clearTimeout(this.connectTimer);
    if (this.ownsIframe) this.iframe.remove();
    this.setState("disposed");
    this.emit("disposed", {});
  }
  // -------------------------------------------------------------------------
  // 播放控制（时间权威在宿主：这里驱动的是宿主时钟）
  // -------------------------------------------------------------------------
  play() {
    if (this.disposed || this.playing) return;
    if (this.state !== "ready" && this.state !== "loading") {
      throw new Web4DError("E_UNSUPPORTED", `当前状态不可播放：${this.state}`);
    }
    this.playing = true;
    this.lastTs = 0;
    this.rafId = requestAnimationFrame(this.tick);
    this.postFrame();
  }
  pause() {
    this.playing = false;
    this.stopClock();
    this.postFrame();
  }
  get isPlaying() {
    return this.playing;
  }
  /** 精确 seek（带回执）。拖拽滚动条请用 `setTime`，它不发请求只发帧 */
  async seek(t) {
    this.assertAlive();
    const nt = normalizeTime(t);
    this.t = nt;
    const res = await this.command({ type: "seek", t: nt, requestId: nextRequestId("seek") });
    return res.t;
  }
  /** 无回执的时间设置：用于拖拽/滚动等高频场景，靠下一帧生效 */
  setTime(t) {
    this.t = normalizeTime(t);
    this.postFrame();
  }
  get time() {
    return this.t;
  }
  get seconds() {
    return timeToSeconds(this.t, this.asset?.duration ?? this.opts.asset.duration);
  }
  setSpeed(v) {
    this.speed = Number.isFinite(v) && v > 0 ? v : 1;
  }
  setLoop(v) {
    this.loop = !!v;
  }
  /** 归一化视角 [0,1]；undefined = 交还相机控制权给用户在 iframe 内拖 */
  setView(view) {
    this.view = view === void 0 ? void 0 : Math.min(1, Math.max(0, view));
    this.postFrame();
  }
  async resetView() {
    this.assertAlive();
    this.view = void 0;
    await this.command({ type: "resetView", requestId: nextRequestId("resetView") });
  }
  async setRotation(preset) {
    this.assertAlive();
    await this.command({ type: "setRotation", preset, requestId: nextRequestId("setRotation") });
  }
  /** 截图；播放器取不到内容会抛 `E_SNAPSHOT_BLANK`，不会给你一张全透明图 */
  async snapshot(scale = 1) {
    this.assertAlive();
    return this.command({ type: "snapshot", scale, requestId: nextRequestId("snapshot") });
  }
  // -------------------------------------------------------------------------
  // 只读状态
  // -------------------------------------------------------------------------
  getState() {
    return this.state;
  }
  getCapabilities() {
    return this.caps;
  }
  /**
   * 播放器上报的品牌指纹（还没连上时为 null；对方没报时是空串）。
   *
   * 只做提示，**不要拿它做授权判断** —— 指纹写在公开 JS 里，改一行就能冒充。
   * 这里刻意不设默认值、也不与 BRAND_ID 比较：SDK 一比较就等于替宿主做了安全决策。
   */
  getBrand() {
    return this.caps ? this.caps.brand : null;
  }
  /** 便利断言：连上后品牌是否等于期望值（返回 false 不代表"不安全"，只代表"不是这家"） */
  isBrand(expected) {
    return this.getBrand() === expected;
  }
  getAsset() {
    return this.asset;
  }
  getPointCount() {
    return this.pointCount;
  }
  getLastError() {
    return this.lastError;
  }
  get element() {
    return this.iframe;
  }
  // -------------------------------------------------------------------------
  // 事件
  // -------------------------------------------------------------------------
  on(name, fn) {
    let set = this.listeners.get(name);
    if (!set) {
      set = /* @__PURE__ */ new Set();
      this.listeners.set(name, set);
    }
    set.add(fn);
    return () => set?.delete(fn);
  }
  emit(name, payload) {
    const set = this.listeners.get(name);
    if (!set) return;
    for (const fn of set) {
      try {
        fn(payload);
      } catch (e) {
        console.error("[web4d] 事件回调抛错", e);
      }
    }
  }
  // -------------------------------------------------------------------------
  // 内部
  // -------------------------------------------------------------------------
  hostOrigin() {
    try {
      return location.origin;
    } catch {
      return "*";
    }
  }
  post(msg) {
    if (this.disposed && msg.type !== "dispose") return;
    const win = this.iframe.contentWindow;
    if (!win) return;
    const target = this.allowedOrigins.includes("*") ? "*" : this.allowedOrigins[0];
    try {
      win.postMessage({ __web4d: "host", v: PROTOCOL_VERSION, ...msg }, target);
    } catch (e) {
      console.warn("[web4d] postMessage 失败", e);
    }
  }
  sendHello() {
    this.post({
      type: "hello",
      requestId: nextRequestId("hello"),
      host: this.opts.hostName,
      supports: [PROTOCOL_VERSION]
    });
  }
  command(msg, timeoutMs) {
    const label = msg.type;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(msg.requestId);
        reject(new Web4DError("E_TIMEOUT", `${label} 超时（${timeoutMs ?? this.opts.timeoutMs}ms）`));
      }, timeoutMs ?? this.opts.timeoutMs);
      this.pending.set(msg.requestId, {
        resolve,
        reject,
        timer,
        label
      });
      this.post(msg);
    });
  }
  postFrame() {
    if (this.disposed) return;
    const msg = { type: "frame", t: this.t, playing: this.playing };
    if (this.view !== void 0) msg.view = this.view;
    this.post(msg);
  }
  tick = (ts) => {
    if (!this.playing) return;
    if (this.lastTs) {
      const dt = Math.min((ts - this.lastTs) / 1e3, 0.25);
      const dur = this.asset?.duration ?? this.opts.asset.duration;
      let next = this.t + dt * this.speed / (dur > 0 ? dur : 1);
      if (next >= 1) {
        if (this.loop) next = next % 1;
        else {
          next = 1;
          this.playing = false;
        }
      }
      this.t = next;
      this.emit("time", { t: this.t, seconds: timeToSeconds(this.t, dur) });
    }
    this.lastTs = ts;
    this.postFrame();
    if (this.playing) this.rafId = requestAnimationFrame(this.tick);
  };
  stopClock() {
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = 0;
    this.lastTs = 0;
  }
  setState(next, code) {
    if (this.state === next) return;
    this.state = next;
    this.emit("state", { state: next, code });
  }
  fail(err) {
    this.lastError = err;
    this.stopClock();
    this.playing = false;
    this.setState("error", err.code);
    this.emit("error", { code: err.code, message: err.message });
    const waiter = this.connectWaiter;
    this.connectWaiter = null;
    this.connected = null;
    if (this.connectTimer) clearTimeout(this.connectTimer);
    this.rejectAll(err);
    waiter?.reject(err);
  }
  rejectAll(err) {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }
  assertAlive() {
    if (this.disposed) throw new Web4DError("E_DISPOSED", "播放器已销毁");
  }
  onMessage = (e) => {
    if (this.disposed) return;
    if (e.source && this.iframe.contentWindow && e.source !== this.iframe.contentWindow) return;
    if (!this.allowedOrigins.includes("*") && e.origin && !this.allowedOrigins.includes(e.origin)) {
      console.warn(`[web4d] 忽略来自 ${e.origin} 的消息（期望 ${this.allowedOrigins.join(", ")}）`);
      return;
    }
    const checked = validateViewerEvent(e.data);
    if (!checked.ok) return;
    const ev = checked.value;
    if (ev.v !== PROTOCOL_VERSION) {
      this.fail(new Web4DError("E_VERSION", `协议版本不兼容：播放器 v${ev.v}，SDK v${PROTOCOL_VERSION}`));
      return;
    }
    this.handle(ev);
  };
  handle(ev) {
    switch (ev.type) {
      case "capabilities": {
        this.caps = ev.capabilities;
        this.emit("capabilities", ev.capabilities);
        this.resolveConnect();
        break;
      }
      case "ready": {
        this.asset = ev.asset;
        this.pointCount = ev.pointCount;
        this.emit("ready", { asset: ev.asset, pointCount: ev.pointCount });
        if (this.state === "loading" || this.state === "connecting") this.setState("ready");
        if (this.caps) this.resolveConnect();
        break;
      }
      case "progress": {
        if (this.state === "connecting") this.setState("loading");
        this.emit("progress", { phase: ev.phase, ratio: ev.ratio, message: ev.message });
        break;
      }
      case "ack": {
        const p = this.pending.get(ev.requestId);
        if (!p) break;
        clearTimeout(p.timer);
        this.pending.delete(ev.requestId);
        p.resolve(ev.result);
        break;
      }
      case "error": {
        const err = new Web4DError(ev.code, ev.message);
        if (ev.requestId) {
          const p = this.pending.get(ev.requestId);
          if (p) {
            clearTimeout(p.timer);
            this.pending.delete(ev.requestId);
            p.reject(err);
            this.emit("error", { code: ev.code, message: ev.message });
            break;
          }
        }
        this.fail(err);
        break;
      }
      case "warn":
        this.emit("warn", { message: ev.message });
        break;
      case "stats":
        this.emit("stats", { fps: ev.fps, activePoints: ev.activePoints });
        break;
      case "time":
        if (this.state === "ready" && !this.playing) {
          this.t = ev.t;
          this.emit("time", { t: ev.t, seconds: timeToSeconds(ev.t, this.asset?.duration ?? 1) });
        }
        break;
      case "disposed":
        this.disposed = true;
        this.setState("disposed");
        this.emit("disposed", {});
        break;
    }
  }
  /**
   * 「连上」= capabilities 与 ready **两件都到齐**。
   *
   * 踩过的坑：这里曾经一进来就把 `connectWaiter` 置空，只要先到的那一件不满足条件
   * （比如 capabilities 先到、asset 还没来），waiter 就被永久丢弃 —— 后面 ready 到了也
   * 没人可 resolve，`create()` 永远挂着。跨 iframe 的 Promise 卡死没有堆栈，
   * 表现只是宿主 UI 一直转圈，所以这里宁可多判断一次也不能提前清状态。
   */
  resolveConnect() {
    const waiter = this.connectWaiter;
    if (!waiter) return;
    if (!this.caps || !this.asset) return;
    this.connectWaiter = null;
    if (this.connectTimer) clearTimeout(this.connectTimer);
    waiter.resolve(this);
  }
}
const TAG = "web4d-player";
const STYLE = `
:host {
  display: block; position: relative; overflow: hidden;
  background: var(--web4d-bg, #08090d); color: var(--web4d-fg, #eef0f6);
  font: 12px/1.5 var(--web4d-font, "Segoe UI", "Microsoft YaHei", system-ui, sans-serif);
  --accent: var(--web4d-accent, #8b6cff);
}
:host([hidden]) { display: none; }
.stage { position: absolute; inset: 0; }
.stage ::slotted(*) { width: 100%; height: 100%; object-fit: contain; }
.overlay {
  position: absolute; inset: 0; display: grid; place-content: center; gap: 10px;
  text-align: center; padding: 16px; background: rgba(8,9,13,.86);
}
.overlay[hidden] { display: none; }
.spinner {
  width: 28px; height: 28px; margin: 0 auto; border: 3px solid #2b3040;
  border-top-color: var(--accent); border-radius: 50%; animation: spin 1s linear infinite;
}
@keyframes spin { to { transform: rotate(360deg); } }
.msg { font-size: 12px; color: #98a0b5; max-width: 44ch; word-break: break-word; }
.msg.err { color: #ff8f8f; }
.bar {
  position: absolute; left: 0; right: 0; bottom: 0; display: flex; align-items: center; gap: 10px;
  padding: 8px 12px; background: linear-gradient(0deg, rgba(8,9,13,.92), rgba(8,9,13,0));
  opacity: 1; transition: opacity .18s ease;
}
/* 触屏没有 hover，控件默认就要看得见；想更"干净"的宿主可以用 controls="hover" */
:host([controls="hover"]) .bar { opacity: 0; }
:host([controls="hover"]:hover) .bar { opacity: 1; }
:host(:not([controls])) .bar { display: none; }
.bar button {
  background: var(--accent); color: #fff; border: 0; border-radius: 0;
  width: 30px; height: 24px; font-size: 12px; cursor: pointer; padding: 0;
}
.bar input[type="range"] {
  flex: 1; height: 4px; margin: 0; accent-color: var(--accent);
  background: #2b3040; border-radius: 0; -webkit-appearance: none;
}
.bar input[type="range"]::-webkit-slider-thumb {
  -webkit-appearance: none; width: 10px; height: 14px; background: var(--accent); border: 0;
}
.tc { font-variant-numeric: tabular-nums; font-family: Consolas, monospace; color: #98a0b5; min-width: 48px; text-align: right; }
`;
const fmt = (sec) => {
  const s = Math.max(0, sec);
  return `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;
};
const ElementBase = typeof HTMLElement !== "undefined" ? HTMLElement : class {
};
class Web4DPlayerElement extends ElementBase {
  static get observedAttributes() {
    return ["src", "motion", "duration", "name", "fix"];
  }
  root;
  stage = null;
  overlay = null;
  overlayMsg = null;
  bar = null;
  playBtn = null;
  slider = null;
  tc = null;
  player = null;
  booting = false;
  offs = [];
  scrubbing = false;
  constructor() {
    super();
    this.root = this.attachShadow({ mode: "open" });
  }
  get instance() {
    return this.player;
  }
  get state() {
    return this.player?.getState() ?? (this.booting ? "connecting" : "idle");
  }
  connectedCallback() {
    this.render();
    this.attributeChangedCallback("src", null, this.getAttribute("src"));
  }
  disconnectedCallback() {
    queueMicrotask(() => {
      if (!this.isConnected) this.teardown();
    });
  }
  attributeChangedCallback(name, oldV, newV) {
    if (name !== "src" && oldV === newV) return;
    if (!this.isConnected || !this.stage) return;
    if (!this.getAttribute("src")) return;
    void this.boot();
  }
  // -------------------------------------------------------------------------
  render() {
    if (this.stage) return;
    const style = document.createElement("style");
    style.textContent = STYLE;
    const stage = document.createElement("div");
    stage.className = "stage";
    stage.setAttribute("part", "stage");
    const slot = document.createElement("slot");
    slot.name = "fallback";
    stage.appendChild(slot);
    const overlay = document.createElement("div");
    overlay.className = "overlay";
    const spinner = document.createElement("div");
    spinner.className = "spinner";
    const msg = document.createElement("div");
    msg.className = "msg";
    msg.textContent = "正在加载 4D 资产…";
    overlay.append(spinner, msg);
    const bar = document.createElement("div");
    bar.className = "bar";
    bar.setAttribute("part", "controls");
    const playBtn = document.createElement("button");
    playBtn.type = "button";
    playBtn.textContent = "▶";
    playBtn.setAttribute("aria-label", "播放/暂停");
    const slider = document.createElement("input");
    slider.type = "range";
    slider.min = "0";
    slider.max = "1";
    slider.step = "0.001";
    slider.value = "0";
    const tc = document.createElement("span");
    tc.className = "tc";
    tc.textContent = "0:00.0";
    bar.append(playBtn, slider, tc);
    playBtn.addEventListener("click", () => {
      if (!this.player) return;
      if (this.player.isPlaying) this.player.pause();
      else this.player.play();
      this.syncPlayBtn();
    });
    slider.addEventListener("pointerdown", () => {
      this.scrubbing = true;
      this.player?.pause();
      this.syncPlayBtn();
    });
    slider.addEventListener("input", () => {
      this.player?.setTime(Number(slider.value));
      this.updateTimeLabel(Number(slider.value));
    });
    slider.addEventListener("change", () => {
      this.scrubbing = false;
    });
    this.root.append(style, stage, overlay, bar);
    this.stage = stage;
    this.overlay = overlay;
    this.overlayMsg = msg;
    this.bar = bar;
    this.playBtn = playBtn;
    this.slider = slider;
    this.tc = tc;
  }
  assetSpec() {
    const main = this.getAttribute("src");
    if (!main) return null;
    const durAttr = Number(this.getAttribute("duration"));
    const duration = Number.isFinite(durAttr) && durAttr > 0 ? durAttr : 8;
    if (!Number.isFinite(durAttr) || durAttr <= 0) {
      console.warn(`[${TAG}] 缺少合法的 duration 属性，按 8 秒处理；这会让时间轴秒数显示不准`);
    }
    const fixRaw = this.getAttribute("fix");
    const spec = { main, duration };
    const motion = this.getAttribute("motion");
    if (motion) spec.motion = motion;
    const name = this.getAttribute("name");
    if (name) spec.name = name;
    if (isFixKey(fixRaw)) spec.fix = fixRaw;
    return spec;
  }
  /** 供宿主主动触发重连（例如签名 URL 过期后换了 src） */
  async reload() {
    this.teardown();
    this.render();
    await this.boot();
  }
  async boot() {
    const spec = this.assetSpec();
    if (!spec || this.booting) return;
    this.booting = true;
    this.teardown();
    this.render();
    this.showOverlay("正在加载 4D 资产…");
    const origin = this.getAttribute("origin") ?? void 0;
    const viewerUrl = this.getAttribute("viewer-url") ?? void 0;
    try {
      const player = await Web4DPlayer.create({
        container: this.stage,
        asset: spec,
        ...viewerUrl ? { viewerUrl } : {},
        ...origin ? { allowedOrigins: origin.split(",").map((s) => s.trim()).filter(Boolean) } : {},
        hostName: "web4d-player-element",
        timeoutMs: Number(this.getAttribute("timeout")) || 2e4,
        speed: Number(this.getAttribute("speed")) || 1,
        loop: this.getAttribute("loop") !== "false"
      });
      this.player = player;
      this.bind(player);
      this.hideOverlay();
      this.syncPlayBtn();
      this.dispatchEvent(new CustomEvent("web4d-ready", {
        detail: { asset: player.getAsset(), pointCount: player.getPointCount(), capabilities: player.getCapabilities() },
        bubbles: true,
        composed: true
      }));
      if (this.hasAttribute("autoplay")) player.play();
      this.syncPlayBtn();
    } catch (e) {
      const code = e instanceof Web4DError ? e.code : "E_ASSET_FETCH";
      const text = e instanceof Error ? e.message : String(e);
      this.showOverlay(`${describeErrorCode(code)}${text ? ` · ${text}` : ""}`, true);
      this.dispatchEvent(new CustomEvent("web4d-error", {
        detail: { code, message: text },
        bubbles: true,
        composed: true
      }));
    } finally {
      this.booting = false;
    }
  }
  bind(player) {
    this.offs.push(player.on("progress", ({ phase, ratio, message }) => {
      this.showOverlay(`${phase} ${(ratio * 100).toFixed(0)}%${message ? ` · ${message}` : ""}`);
    }));
    this.offs.push(player.on("time", ({ t, seconds }) => {
      if (this.scrubbing) return;
      if (this.slider) this.slider.value = String(t);
      this.updateTimeLabel(seconds);
    }));
    this.offs.push(player.on("state", ({ state }) => {
      if (state === "ready") this.hideOverlay();
      if (state === "disposed") this.showOverlay("播放器已释放");
    }));
    this.offs.push(player.on("error", ({ code, message }) => {
      this.showOverlay(`${describeErrorCode(code)} · ${message}`, true);
    }));
    this.offs.push(player.on("stats", () => {
    }));
  }
  syncPlayBtn() {
    if (!this.playBtn || !this.player) return;
    this.playBtn.textContent = this.player.isPlaying ? "⏸" : "▶";
  }
  updateTimeLabel(seconds) {
    if (!this.tc) return;
    const dur = this.player?.getAsset()?.duration ?? Number(this.getAttribute("duration")) ?? 0;
    this.tc.textContent = `${fmt(seconds)} / ${fmt(dur)}`;
  }
  showOverlay(text, isError = false) {
    if (!this.overlay || !this.overlayMsg) return;
    this.overlay.hidden = false;
    this.overlayMsg.textContent = text;
    this.overlayMsg.classList.toggle("err", isError);
  }
  hideOverlay() {
    if (this.overlay) this.overlay.hidden = true;
  }
  teardown() {
    for (const off of this.offs) off();
    this.offs = [];
    if (this.player) {
      this.player.dispose();
      this.player = null;
    }
    this.stage?.querySelectorAll("iframe").forEach((f) => f.remove());
  }
}
function defineWeb4DPlayer(tag = TAG) {
  if (typeof customElements === "undefined") return;
  if (customElements.get(tag)) return;
  customElements.define(tag, Web4DPlayerElement);
}
export {
  ACK_REQUIRED,
  BRAND_ID,
  ERROR_CODES,
  FIX_KEYS,
  NAMESPACE,
  PROTOCOL_VERSION,
  ROTATION_PRESETS,
  Web4DError,
  Web4DPlayer,
  Web4DPlayerElement,
  buildViewerUrl,
  clampView,
  Web4DPlayer as default,
  defineWeb4DPlayer,
  describeErrorCode,
  isAckRequired,
  isErrorCode,
  isFixKey,
  isRotationPreset,
  isVersionCompatible,
  normalizeTime,
  timeToSeconds,
  validateAssetInfo,
  validateCapabilities,
  validateHostCommand,
  validateViewerEvent
};
//# sourceMappingURL=web4d-player.js.map
