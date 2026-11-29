/**
 * web4D 宿主 SDK（`Web4DPlayer`）
 * ================================================================
 *
 * 给**任意第三方系统**用的一层薄壳：三行接入一个 4D 高斯播放器。
 *
 * ```ts
 * import { Web4DPlayer } from 'web4d-player';
 * const player = await Web4DPlayer.create({
 *   container: document.querySelector('#stage'),
 *   viewerUrl: 'https://viewer.example.com/',
 *   asset: { main: '/api/assets/wedding.4dgs', duration: 11 },
 * });
 * player.play();
 * ```
 *
 * 设计取舍（每条都对应一个具体故障模式）：
 *
 * | 决策 | 为什么 |
 * |---|---|
 * | **iframe 而不是同页挂载** | 引擎吃 WebGPU + 共享 device shim，且是全局单例；同页挂载两个实例会抢 device。iframe 是唯一能做到「一个页面里放 N 个播放器」还不互相污染的隔离边界 |
 * | **时间权威在宿主** | 播放器自带时钟只在独立窗口用。宿主播放器要跟页面其它内容（字幕、图表、动画）对齐，必须由宿主发帧；播放器收到 `frame` 就让位自己的时钟 |
 * | **`create()` 就等到 ready** | 调用方拿到的实例一定「已经能出画」。把「加载中」藏在内部，避免调用方自己写轮询（这是集成方最容易写错的地方） |
 * | **命令 Promise 化 + 超时** | 跨 iframe 没有同步调用。没有超时的 Promise 会把宿主的 UI 卡在 loading；默认 20s 是有意的（大资产下载慢），但必须能配 |
 * | **换资产 = 重新导航** | 引擎的 ONNX 模型 / pointCloud 生命周期无法安全热替换（见 web4d-boot.ts 的 assetSelect 也是整页重载）。SDK 把这条异步性包成 `load()` 的 Promise，调用方看不到重载 |
 */

import {
  PROTOCOL_VERSION,
  buildViewerUrl,
  normalizeTime,
  timeToSeconds,
  validateViewerEvent,
  type AssetInfo,
  type Capabilities,
  type ErrorCode,
  type FixKey,
  type RotationPreset,
  type ViewerEvent,
} from './protocol';

export class Web4DError extends Error {
  readonly code: ErrorCode;
  readonly detail?: string;
  constructor(code: ErrorCode, message: string, detail?: string) {
    super(message);
    this.name = 'Web4DError';
    this.code = code;
    this.detail = detail;
  }
}

export type PlayerState = 'idle' | 'connecting' | 'loading' | 'ready' | 'error' | 'disposed';

export interface AssetSpec {
  /** 主资产 URL：`.4dgs` / `.onnx` / `.ftgs.ply`（按播放器 capabilities.formats 判断） */
  main: string;
  /** 原生 4D 的运动学缓冲 URL（`.motion.bin`）；给了才走 GPU 求值 */
  motion?: string;
  /** 资产时域长度（秒）。必须与资产本身一致，否则 seek 的秒数换算会整体偏移 */
  duration: number;
  name?: string;
  /** 坐标校正预设，默认 'auto' */
  fix?: FixKey;
}

export interface Web4DPlayerOptions {
  /** 播放器部署地址（iframe src 的基址），默认当前 origin 的 `/` */
  viewerUrl?: string;
  /** 容器；与 `iframe` 二选一 */
  container?: HTMLElement;
  /** 接管一个已存在的 iframe（微前端 / SSR 直出场景）；给了就不再创建 iframe */
  iframe?: HTMLIFrameElement;
  asset: AssetSpec;
  /** 校验播放器回包的 origin 白名单，默认按 viewerUrl 推导 */
  allowedOrigins?: string[];
  /** 握手/命令超时（毫秒），默认 20000 */
  timeoutMs?: number;
  /** 宿主标识，进日志与能力报表，不参与鉴权 */
  hostName?: string;
  /** 播放速率，默认 1 */
  speed?: number;
  /** 是否循环，默认 true */
  loop?: boolean;
}

export interface Web4DEvents {
  state: { state: PlayerState; code?: ErrorCode };
  capabilities: Capabilities;
  ready: { asset: AssetInfo; pointCount: number };
  progress: { phase: string; ratio: number; message?: string };
  error: { code: ErrorCode; message: string };
  warn: { message: string };
  stats: { fps: number; activePoints?: number };
  time: { t: number; seconds: number };
  disposed: Record<string, never>;
}

type Listener<T> = (payload: T) => void;

interface Pending {
  resolve: (value: unknown) => void;
  reject: (err: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
  label: string;
}

let reqSeq = 0;
const nextRequestId = (label: string): string => `${label}-${++reqSeq}-${Date.now().toString(36)}`;

/**
 * 默认 viewer 地址：与宿主同源则用 `/`，否则必须显式传（不猜）。
 * 猜地址会得到「白屏 + 超时」，比直接报错难查。
 */
function defaultViewerUrl(): string {
  if (typeof location === 'undefined') return '/';
  return new URL('/', location.href).toString();
}

function originOf(url: string): string | undefined {
  try {
    const base = typeof location !== 'undefined' ? location.href : undefined;
    return new URL(url, base).origin;
  } catch {
    return undefined;
  }
}

export class Web4DPlayer {
  private readonly opts: Required<Pick<Web4DPlayerOptions, 'asset' | 'timeoutMs' | 'speed' | 'loop' | 'hostName'>>;
  private readonly iframe: HTMLIFrameElement;
  private readonly ownsIframe: boolean;
  /** 播放器部署地址；换资产重新导航时要用同一个基址 */
  private readonly viewerUrl: string;
  private readonly viewerOrigin: string;
  private readonly allowedOrigins: string[];

  private state: PlayerState = 'idle';
  private caps: Capabilities | null = null;
  private asset: AssetInfo | null = null;
  private pointCount = 0;
  private lastError: Web4DError | null = null;

  private readonly listeners = new Map<string, Set<Listener<never>>>();
  private readonly pending = new Map<string, Pending>();

  // 宿主时钟
  private t = 0;
  private playing = false;
  private view: number | undefined;
  private rafId = 0;
  private lastTs = 0;
  private speed: number;
  private loop: boolean;

  private connected: Promise<Web4DPlayer> | null = null;
  private connectWaiter: { resolve: (p: Web4DPlayer) => void; reject: (e: unknown) => void } | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  private constructor(opts: Web4DPlayerOptions) {
    this.opts = {
      asset: opts.asset,
      timeoutMs: opts.timeoutMs ?? 20000,
      speed: opts.speed ?? 1,
      loop: opts.loop ?? true,
      hostName: opts.hostName ?? 'host',
    };
    this.speed = this.opts.speed;
    this.loop = this.opts.loop;

    const base = opts.viewerUrl ?? defaultViewerUrl();
    this.viewerUrl = base;
    this.viewerOrigin = originOf(base) ?? '*';
    this.allowedOrigins = opts.allowedOrigins ?? (this.viewerOrigin === '*' ? ['*'] : [this.viewerOrigin]);

    if (opts.iframe) {
      this.iframe = opts.iframe;
      this.ownsIframe = false;
    } else {
      if (!opts.container) throw new Error('Web4DPlayer: 需要 container 或 iframe');
      this.iframe = document.createElement('iframe');
      this.ownsIframe = true;
      this.iframe.title = 'web4D 4D 高斯播放器';
      this.iframe.setAttribute('allowfullscreen', '');
      // 播放器要用 referrer 推导 origin 白名单，所以必须发 origin（不带 path）
      this.iframe.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
      this.iframe.style.cssText = [
        'display:block', 'width:100%', 'height:100%', 'border:0',
        'background:#08090d', 'color-scheme:dark',
      ].join(';');
      opts.container.appendChild(this.iframe);
    }

    window.addEventListener('message', this.onMessage);
  }

  // -------------------------------------------------------------------------
  // 生命周期
  // -------------------------------------------------------------------------

  /** 创建并等到「资产已加载完、可以出画」。失败时抛 `Web4DError`（带 code） */
  static create(opts: Web4DPlayerOptions): Promise<Web4DPlayer> {
    const p = new Web4DPlayer(opts);
    return p.connect();
  }

  /** 重新握手 / 加载（换资产也走它）。幂等：已连接则直接返回 */
  connect(): Promise<Web4DPlayer> {
    if (this.disposed) return Promise.reject(new Web4DError('E_DISPOSED', '播放器已销毁'));
    if (this.connected) return this.connected;

    this.connected = new Promise<Web4DPlayer>((resolve, reject) => {
      this.connectWaiter = { resolve, reject };
    });

    this.setState('connecting');
    const url = buildViewerUrl(this.viewerUrl, {
      asset: this.opts.asset.main,
      motion: this.opts.asset.motion,
      duration: this.opts.asset.duration,
      fix: this.opts.asset.fix,
      hostOrigin: this.hostOrigin(),
    });
    this.iframe.src = url;

    // iframe 真的 load 之后再握手：某些浏览器在 src 赋值瞬间发消息会丢
    const sendHello = () => this.sendHello();
    this.iframe.addEventListener('load', sendHello, { once: true });
    // 兜底：iframe 已被 load 过（接管场景）时 load 不再触发
    if (this.iframe.contentWindow && this.iframe.src) {
      setTimeout(sendHello, 300);
    }

    // 握手总超时：判据是「有没有拿到 capabilities」，**不是** state。
    // 踩过的坑：真实播放器和某些替身会先自发一条 ready（资产已就绪）再等 hello，
    // 于是 state 已经变成 'ready'；若这里按 state 判断，握手失败就永远不超时，
    // create() 会永久挂起 —— 宿主看到的就是"一直转圈且没有任何错误"。
    const timer = setTimeout(() => {
      if (!this.caps) {
        this.fail(new Web4DError('E_TIMEOUT', `等待播放器握手超时（${this.opts.timeoutMs}ms）：${url}`));
      }
    }, this.opts.timeoutMs);
    this.connectTimer = timer;

    return this.connected;
  }

  /** 换资产：整页重载播放器，等到新资产 ready 才 resolve（调用方看不到重载） */
  async load(asset: AssetSpec): Promise<{ asset: AssetInfo; pointCount: number }> {
    this.assertAlive();
    this.opts.asset = asset;
    this.t = 0;
    this.stopClock();
    this.playing = false;
    this.connected = null;
    this.asset = null;
    this.pointCount = 0;
    await this.connect();
    if (!this.asset) throw new Web4DError('E_ASSET_PARSE', '资产加载完成但没有拿到资产信息');
    return { asset: this.asset, pointCount: this.pointCount };
  }

  dispose(): void {
    if (this.disposed) return;
    this.stopClock();
    // 尽力通知播放器释放 GPU 资源；不等回执（宿主可能已经在卸载页面）
    this.post({ type: 'dispose', requestId: nextRequestId('dispose') });
    this.disposed = true;
    this.rejectAll(new Web4DError('E_DISPOSED', '播放器已销毁'));
    window.removeEventListener('message', this.onMessage);
    if (this.connectTimer) clearTimeout(this.connectTimer);
    if (this.ownsIframe) this.iframe.remove();
    this.setState('disposed');
    this.emit('disposed', {});
  }

  // -------------------------------------------------------------------------
  // 播放控制（时间权威在宿主：这里驱动的是宿主时钟）
  // -------------------------------------------------------------------------

  play(): void {
    if (this.disposed || this.playing) return;
    if (this.state !== 'ready' && this.state !== 'loading') {
      throw new Web4DError('E_UNSUPPORTED', `当前状态不可播放：${this.state}`);
    }
    this.playing = true;
    this.lastTs = 0;
    this.rafId = requestAnimationFrame(this.tick);
    this.postFrame();
  }

  pause(): void {
    this.playing = false;
    this.stopClock();
    this.postFrame();
  }

  get isPlaying(): boolean {
    return this.playing;
  }

  /** 精确 seek（带回执）。拖拽滚动条请用 `setTime`，它不发请求只发帧 */
  async seek(t: number): Promise<number> {
    this.assertAlive();
    const nt = normalizeTime(t);
    this.t = nt;
    const res = await this.command<{ t: number }>({ type: 'seek', t: nt, requestId: nextRequestId('seek') });
    return res.t;
  }

  /** 无回执的时间设置：用于拖拽/滚动等高频场景，靠下一帧生效 */
  setTime(t: number): void {
    this.t = normalizeTime(t);
    this.postFrame();
  }

  get time(): number {
    return this.t;
  }

  get seconds(): number {
    return timeToSeconds(this.t, this.asset?.duration ?? this.opts.asset.duration);
  }

  setSpeed(v: number): void {
    this.speed = Number.isFinite(v) && v > 0 ? v : 1;
  }

  setLoop(v: boolean): void {
    this.loop = !!v;
  }

  /** 归一化视角 [0,1]；undefined = 交还相机控制权给用户在 iframe 内拖 */
  setView(view: number | undefined): void {
    this.view = view === undefined ? undefined : Math.min(1, Math.max(0, view));
    this.postFrame();
  }

  async resetView(): Promise<void> {
    this.assertAlive();
    this.view = undefined;
    await this.command({ type: 'resetView', requestId: nextRequestId('resetView') });
  }

  async setRotation(preset: RotationPreset): Promise<void> {
    this.assertAlive();
    await this.command({ type: 'setRotation', preset, requestId: nextRequestId('setRotation') });
  }

  /** 截图；播放器取不到内容会抛 `E_SNAPSHOT_BLANK`，不会给你一张全透明图 */
  async snapshot(scale = 1): Promise<{ dataUrl: string; width: number; height: number }> {
    this.assertAlive();
    return this.command({ type: 'snapshot', scale, requestId: nextRequestId('snapshot') });
  }

  // -------------------------------------------------------------------------
  // 只读状态
  // -------------------------------------------------------------------------

  getState(): PlayerState {
    return this.state;
  }

  getCapabilities(): Capabilities | null {
    return this.caps;
  }

  /**
   * 播放器上报的品牌指纹（还没连上时为 null；对方没报时是空串）。
   *
   * 只做提示，**不要拿它做授权判断** —— 指纹写在公开 JS 里，改一行就能冒充。
   * 这里刻意不设默认值、也不与 BRAND_ID 比较：SDK 一比较就等于替宿主做了安全决策。
   */
  getBrand(): string | null {
    return this.caps ? this.caps.brand : null;
  }

  /** 便利断言：连上后品牌是否等于期望值（返回 false 不代表"不安全"，只代表"不是这家"） */
  isBrand(expected: string): boolean {
    return this.getBrand() === expected;
  }

  getAsset(): AssetInfo | null {
    return this.asset;
  }

  getPointCount(): number {
    return this.pointCount;
  }

  getLastError(): Web4DError | null {
    return this.lastError;
  }

  get element(): HTMLIFrameElement {
    return this.iframe;
  }

  // -------------------------------------------------------------------------
  // 事件
  // -------------------------------------------------------------------------

  on<K extends keyof Web4DEvents>(name: K, fn: Listener<Web4DEvents[K]>): () => void {
    let set = this.listeners.get(name);
    if (!set) {
      set = new Set();
      this.listeners.set(name, set);
    }
    set.add(fn as Listener<never>);
    return () => set?.delete(fn as Listener<never>);
  }

  private emit<K extends keyof Web4DEvents>(name: K, payload: Web4DEvents[K]): void {
    const set = this.listeners.get(name);
    if (!set) return;
    for (const fn of set) {
      try {
        (fn as Listener<Web4DEvents[K]>)(payload);
      } catch (e) {
        console.error('[web4d] 事件回调抛错', e);
      }
    }
  }

  // -------------------------------------------------------------------------
  // 内部
  // -------------------------------------------------------------------------

  private hostOrigin(): string {
    try {
      return location.origin;
    } catch {
      return '*';
    }
  }

  private post(msg: Record<string, unknown>): void {
    if (this.disposed && msg.type !== 'dispose') return;
    const win = this.iframe.contentWindow;
    if (!win) return;
    const target = this.allowedOrigins.includes('*') ? '*' : this.allowedOrigins[0];
    try {
      win.postMessage({ __web4d: 'host', v: PROTOCOL_VERSION, ...msg }, target);
    } catch (e) {
      console.warn('[web4d] postMessage 失败', e);
    }
  }

  private sendHello(): void {
    this.post({
      type: 'hello',
      requestId: nextRequestId('hello'),
      host: this.opts.hostName,
      supports: [PROTOCOL_VERSION],
    });
  }

  private command<T = void>(msg: { type: string; requestId: string } & Record<string, unknown>, timeoutMs?: number): Promise<T> {
    const label = msg.type;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(msg.requestId);
        reject(new Web4DError('E_TIMEOUT', `${label} 超时（${timeoutMs ?? this.opts.timeoutMs}ms）`));
      }, timeoutMs ?? this.opts.timeoutMs);
      this.pending.set(msg.requestId, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
        label,
      });
      this.post(msg);
    });
  }

  private postFrame(): void {
    if (this.disposed) return;
    const msg: Record<string, unknown> = { type: 'frame', t: this.t, playing: this.playing };
    if (this.view !== undefined) msg.view = this.view;
    this.post(msg);
  }

  private tick = (ts: number): void => {
    if (!this.playing) return;
    if (this.lastTs) {
      const dt = Math.min((ts - this.lastTs) / 1000, 0.25); // 切标签页回来别一口气跳完
      const dur = this.asset?.duration ?? this.opts.asset.duration;
      let next = this.t + (dt * this.speed) / (dur > 0 ? dur : 1);
      if (next >= 1) {
        if (this.loop) next = next % 1;
        else {
          next = 1;
          this.playing = false;
        }
      }
      this.t = next;
      this.emit('time', { t: this.t, seconds: timeToSeconds(this.t, dur) });
    }
    this.lastTs = ts;
    this.postFrame();
    if (this.playing) this.rafId = requestAnimationFrame(this.tick);
  };

  private stopClock(): void {
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = 0;
    this.lastTs = 0;
  }

  private setState(next: PlayerState, code?: ErrorCode): void {
    if (this.state === next) return;
    this.state = next;
    this.emit('state', { state: next, code });
  }

  private fail(err: Web4DError): void {
    this.lastError = err;
    this.stopClock();
    this.playing = false;
    this.setState('error', err.code);
    this.emit('error', { code: err.code, message: err.message });
    const waiter = this.connectWaiter;
    this.connectWaiter = null;
    this.connected = null;
    if (this.connectTimer) clearTimeout(this.connectTimer);
    this.rejectAll(err);
    waiter?.reject(err);
  }

  private rejectAll(err: Web4DError): void {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }

  private assertAlive(): void {
    if (this.disposed) throw new Web4DError('E_DISPOSED', '播放器已销毁');
  }

  private onMessage = (e: MessageEvent): void => {
    if (this.disposed) return;
    // 只认自己这个 iframe 的消息（同一页面多个播放器时必须隔离）
    if (e.source && this.iframe.contentWindow && e.source !== this.iframe.contentWindow) return;
    if (!this.allowedOrigins.includes('*') && e.origin && !this.allowedOrigins.includes(e.origin)) {
      console.warn(`[web4d] 忽略来自 ${e.origin} 的消息（期望 ${this.allowedOrigins.join(', ')}）`);
      return;
    }

    const checked = validateViewerEvent(e.data);
    if (!checked.ok) return; // 不是我们的消息，静默忽略
    const ev = checked.value;

    if (ev.v !== PROTOCOL_VERSION) {
      this.fail(new Web4DError('E_VERSION', `协议版本不兼容：播放器 v${ev.v}，SDK v${PROTOCOL_VERSION}`));
      return;
    }

    this.handle(ev);
  };

  private handle(ev: ViewerEvent): void {
    switch (ev.type) {
      case 'capabilities': {
        this.caps = ev.capabilities;
        this.emit('capabilities', ev.capabilities);
        // 时序两种都可能：ready 先到（播放器启动即上报）或 hello 回执先到
        this.resolveConnect();
        break;
      }
      case 'ready': {
        this.asset = ev.asset;
        this.pointCount = ev.pointCount;
        this.emit('ready', { asset: ev.asset, pointCount: ev.pointCount });
        if (this.state === 'loading' || this.state === 'connecting') this.setState('ready');
        // 只有「能力 + 资产都到手」才算连接完成
        if (this.caps) this.resolveConnect();
        break;
      }
      case 'progress': {
        if (this.state === 'connecting') this.setState('loading');
        this.emit('progress', { phase: ev.phase, ratio: ev.ratio, message: ev.message });
        break;
      }
      case 'ack': {
        const p = this.pending.get(ev.requestId);
        if (!p) break;
        clearTimeout(p.timer);
        this.pending.delete(ev.requestId);
        p.resolve(ev.result);
        break;
      }
      case 'error': {
        const err = new Web4DError(ev.code, ev.message);
        if (ev.requestId) {
          const p = this.pending.get(ev.requestId);
          if (p) {
            clearTimeout(p.timer);
            this.pending.delete(ev.requestId);
            p.reject(err);
            this.emit('error', { code: ev.code, message: ev.message });
            break;
          }
        }
        this.fail(err);
        break;
      }
      case 'warn':
        this.emit('warn', { message: ev.message });
        break;
      case 'stats':
        this.emit('stats', { fps: ev.fps, activePoints: ev.activePoints });
        break;
      case 'time':
        // 播放器自己驱动时（宿主没发帧）才认它的时间；否则宿主是权威，忽略以免回环抖动
        if (this.state === 'ready' && !this.playing) {
          this.t = ev.t;
          this.emit('time', { t: ev.t, seconds: timeToSeconds(ev.t, this.asset?.duration ?? 1) });
        }
        break;
      case 'disposed':
        this.disposed = true;
        this.setState('disposed');
        this.emit('disposed', {});
        break;
      default:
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
  private resolveConnect(): void {
    const waiter = this.connectWaiter;
    if (!waiter) return;
    if (!this.caps || !this.asset) return; // 缺一件就继续等（超时由 connectTimer 兜底）
    this.connectWaiter = null;
    if (this.connectTimer) clearTimeout(this.connectTimer);
    waiter.resolve(this);
  }
}
