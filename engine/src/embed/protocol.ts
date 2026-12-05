/**
 * web4D 嵌入协议 v1 —— **单一真源**
 * ================================================================
 *
 * 这个文件是全项目唯一一处定义「宿主 ↔ 播放器」线上契约的地方：
 * 宿主 SDK（`host-sdk.ts`）、播放器侧桥（`bridge.ts`）、验收脚本、
 * 假播放器（`public/embed-mock.html`）全部 import 它。
 *
 * 硬约束（违反即失去可测性）：
 *   1. **零 import**。纯类型 + 纯函数，不碰 DOM / window / fetch。
 *      这样 `tsc protocol.ts` 出来的单个 .js 能被 Node 直接 import 做单测，
 *      不需要打包器，也不会因为依赖树把浏览器代码拖进 Node。
 *   2. **校验是白名单拷贝**，不是 `raw as HostCommand`。外部消息来自
 *      `postMessage`，字段可能被任何一方伪造；校验函数返回**重建后的新对象**，
 *      下游只见到已知字段，未知字段一律丢弃。
 *   3. **每条命令都要声明「要不要回执」**（`ACK_REQUIRED`）。这是踩过的坑：
 *      每帧一条 `frame` 如果也要求回执，60fps 下就是 60 次 ack 风暴 +
 *      60 个悬着的 Promise。
 *
 * 设计决策（详见 docs/4DGS插件化与宿主嵌入-v1.0.md §3）：
 *   - **资产是构造参数，不是运行时命令**。切换资产靠换 iframe URL 整页重载，
 *     因为引擎的 ONNX 模型注册 / pointCloud 生命周期无法安全热替换
 *     （见 web4d-boot.ts 里 assetSelect 的 change 处理也是重载）。
 *     所以协议里**没有 `load` 命令**，`ready` 事件携带当前资产信息。
 *   - **`frame` 是状态覆盖，不是事件**。`{t, view, playing}` 幂等、可丢、
 *     不需要保序；丢了下一帧就补上。因此它不需要 requestId，也不需要 ack。
 *   - **`hello` 是唯一必须的第一步**。宿主必须先拿到 `capabilities` 才能
 *     决定 UI（有没有 WebGPU、支不支持原生 4D、能不能截图），
 *     否则就是在猜。
 */

export const PROTOCOL_VERSION = 1;

/**
 * 播放器品牌指纹（32 位小写十六进制），与容器 `BRND` section 里的是同一个值。
 * 三处必须逐字相同：`tools/4dgs/4dgs_ref.py`、`src/io/4dgs_container.ts`、本文件。
 * `verify/check_brand_watermark.py` 的 A1/A7 会从源码里读出来比对，防止漂移。
 */
export const BRAND_ID = 'd642a93e514ebf10b22d8d920cbc934d';

/** 消息命名空间：所有消息的第一个字段都是它，用来快速丢弃无关消息 */
export const NAMESPACE = '__web4d';

// ---------------------------------------------------------------------------
// 错误码
// ---------------------------------------------------------------------------

/**
 * 错误码是**宿主做降级决策的依据**，所以必须是闭集、必须区分可恢复性。
 *
 * | 码 | 谁产生 | 宿主应该做什么 |
 * |---|---|---|
 * | `E_NO_WEBGPU` | viewer | 显示降级层（海报/视频/提示换浏览器），不要继续等 |
 * | `E_ASSET_FETCH` | viewer | 检查 URL / CORS / 签名过期，可重试 |
 * | `E_ASSET_PARSE` | viewer | 资产本身有问题，重试无用，换资产或报错给用户 |
 * | `E_VERSION` | 双向 | 宿主或播放器版本不匹配，提示升级，不要重试 |
 * | `E_UNSUPPORTED` | viewer | 命令/资产能力不支持（如 shN>0、Gracia .mint），换路径 |
 * | `E_TIMEOUT` | host | 播放器没回执，多半是跨域/白屏/被拦截，降级 |
 * | `E_DISPOSED` | 双向 | 已销毁还发命令，是宿主侧时序 bug |
 * | `E_SNAPSHOT_BLANK` | viewer | 截图取到全透明帧（WebGPU 交换链已清空），重试或放弃 |
 * | `E_BAD_COMMAND` | viewer | 消息结构非法，是宿主实现 bug，打日志 |
 */
export const ERROR_CODES = [
  'E_NO_WEBGPU',
  'E_ASSET_FETCH',
  'E_ASSET_PARSE',
  'E_VERSION',
  'E_UNSUPPORTED',
  'E_TIMEOUT',
  'E_DISPOSED',
  'E_SNAPSHOT_BLANK',
  'E_BAD_COMMAND',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

const ERROR_TEXT: Record<ErrorCode, string> = {
  E_NO_WEBGPU: '当前浏览器/GPU 不支持 WebGPU（需要 Chrome/Edge 113+ 且 shader-f16）',
  E_ASSET_FETCH: '4D 资产下载失败（URL / CORS / 签名过期）',
  E_ASSET_PARSE: '4D 资产解析失败（文件损坏或格式不符）',
  E_VERSION: '嵌入协议版本不匹配',
  E_UNSUPPORTED: '该能力/格式不受支持',
  E_TIMEOUT: '等待播放器响应超时',
  E_DISPOSED: '播放器已销毁',
  E_SNAPSHOT_BLANK: '截图取到空帧（WebGPU 交换链已清空）',
  E_BAD_COMMAND: '宿主发来的命令结构非法',
};

/** 给宿主 UI 用的中文文案；未知码原样返回，避免吞掉新版本播放器的信息 */
export function describeErrorCode(code: string): string {
  return (ERROR_TEXT as Record<string, string>)[code] ?? code;
}

export function isErrorCode(x: unknown): x is ErrorCode {
  return typeof x === 'string' && (ERROR_CODES as readonly string[]).includes(x);
}

// ---------------------------------------------------------------------------
// 枚举
// ---------------------------------------------------------------------------

/** 坐标校正预设，与 web4d-boot.ts 的 FIX_TABLE 一一对应 */
export type FixKey = 'auto' | 'none' | 'flipY' | 'flipZ' | 'rotx180';
export const FIX_KEYS: readonly FixKey[] = ['auto', 'none', 'flipY', 'flipZ', 'rotx180'];

/** 模型朝向预设，与 web4d-boot.ts 的 ROT_PRESETS 一一对应 */
export type RotationPreset = 'base' | 'x180' | 'y180' | 'z180';
export const ROTATION_PRESETS: readonly RotationPreset[] = ['base', 'x180', 'y180', 'z180'];

export function isFixKey(x: unknown): x is FixKey {
  return typeof x === 'string' && (FIX_KEYS as readonly string[]).includes(x);
}

export function isRotationPreset(x: unknown): x is RotationPreset {
  return typeof x === 'string' && (ROTATION_PRESETS as readonly string[]).includes(x);
}

// ---------------------------------------------------------------------------
// 校验结果
// ---------------------------------------------------------------------------

export type Validation<T> = { ok: true; value: T } | { ok: false; reason: string };

const fail = <T>(reason: string): Validation<T> => ({ ok: false, reason });

function isPlainObject(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

function isFiniteNumber(x: unknown): x is number {
  return typeof x === 'number' && Number.isFinite(x);
}

// ---------------------------------------------------------------------------
// 宿主 → 播放器命令
// ---------------------------------------------------------------------------

export type HostCommandType =
  | 'hello'
  | 'ping'
  | 'frame'
  | 'seek'
  | 'play'
  | 'pause'
  | 'setView'
  | 'resetView'
  | 'setRotation'
  | 'resize'
  | 'snapshot'
  | 'dispose';

/**
 * 哪些命令必须带 requestId 并期待回执。
 * - `frame` / `resize` 是高频状态同步，**不回执**（回了就是消息风暴）
 * - `ping` 是探活，回了就是一条 ready 事件，也不该带 requestId
 * - 其余命令都是一次性动作，宿主必须能知道成功/失败，所以**必须回执**
 */
export const ACK_REQUIRED: Readonly<Record<HostCommandType, boolean>> = {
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
  dispose: true,
};

export function isAckRequired(type: string): boolean {
  return (ACK_REQUIRED as Record<string, boolean>)[type] === true;
}

interface HostBase {
  __web4d: 'host';
  v: number;
}

export interface HostHello extends HostBase {
  type: 'hello';
  requestId: string;
  /** 宿主系统标识，只用于日志/能力报表，不参与鉴权 */
  host?: string;
  /** 宿主支持的协议版本（数组），用于将来的多版本共存 */
  supports?: number[];
}

/**
 * 探活。
 *
 * v0 时代宿主在 iframe onLoad 时发一条 `{__web4d:'host', type:'ping'}`，
 * 播放器就绪就回一条 `ready`。协议 v1 重构时漏了这个类型，后果很隐蔽：
 * `frontend/src/pages/Player.tsx` 的状态徽章会一直显示
 * 「未连接：unknown type: ping」，而画面其实完全正常 —— 看着坏了其实没坏，
 * 排查成本极高。所以必须保留，且**不带 requestId**（探活不该产生回执）。
 */
export interface HostPing extends HostBase {
  type: 'ping';
}

export interface HostFrame extends HostBase {
  type: 'frame';
  /** 归一化时间 [0,1)，越界由播放器自行 wrap（不报错，避免宿主时钟抖动打断播放） */
  t: number;
  /** 归一化视角 [0,1)，省略表示「不接管相机」（把 6DoF 留给用户在 iframe 内拖） */
  view?: number;
  playing?: boolean;
}

export interface HostSeek extends HostBase {
  type: 'seek';
  t: number;
  requestId: string;
}

export interface HostPlayPause extends HostBase {
  type: 'play' | 'pause';
  requestId: string;
}

export interface HostSetView extends HostBase {
  type: 'setView';
  view: number;
  requestId: string;
}

export interface HostResetView extends HostBase {
  type: 'resetView';
  requestId: string;
}

export interface HostSetRotation extends HostBase {
  type: 'setRotation';
  preset: RotationPreset;
  requestId: string;
}

export interface HostResize extends HostBase {
  type: 'resize';
  width: number;
  height: number;
  /** 设备像素比；用于截图等需要物理像素的场景，可省略 */
  dpr?: number;
}

export interface HostSnapshot extends HostBase {
  type: 'snapshot';
  requestId: string;
  /** 输出缩放（0.1~1），默认 1；用于宿主生成缩略图，别传 4 想要"高清"——canvas 没有更多像素 */
  scale?: number;
}

export interface HostDispose extends HostBase {
  type: 'dispose';
  requestId: string;
}

export type HostCommand =
  | HostHello
  | HostPing
  | HostFrame
  | HostSeek
  | HostPlayPause
  | HostSetView
  | HostResetView
  | HostSetRotation
  | HostResize
  | HostSnapshot
  | HostDispose;

const HOST_TYPES: readonly string[] = [
  'hello', 'ping', 'frame', 'seek', 'play', 'pause', 'setView',
  'resetView', 'setRotation', 'resize', 'snapshot', 'dispose',
];

/**
 * 校验并**重建**一条宿主命令。
 *
 * 注意 `v` 的检查不在里面：版本不匹配要回 `E_VERSION`（带 requestId），
 * 属于「合法消息但版本不对」，与「结构非法」是两件事。
 */
export function validateHostCommand(raw: unknown): Validation<HostCommand> {
  if (!isPlainObject(raw)) return fail('not an object');
  if (raw[NAMESPACE] !== 'host') return fail('namespace is not host');
  /**
   * 兼容窗口：v0 时代的裸帧（`{__web4d:'host', type:'frame', t, view}`，**没有 v 字段**）。
   *
   * 为什么要留这个窗口：老宿主页（`frontend/src/pages/Player.tsx` v0.8.x）已经在用，
   * 而它是**内嵌在我们自己产品里**的。如果这里直接判"缺 v = 非法"，老宿主的表现是
   * 「画面卡住、没有任何报错」—— 这种失败模式比报错糟糕十倍（没有任何线索）。
   * 注意这**不是**宽容版本解析：`v` 存在但不等于 1 仍然判 `E_VERSION`（见 §D4）。
   */
  const v = raw.v === undefined ? PROTOCOL_VERSION : raw.v;
  if (!isFiniteNumber(v)) return fail('missing numeric v');

  const type = raw.type;
  if (typeof type !== 'string' || !HOST_TYPES.includes(type)) {
    return fail(`unknown type: ${String(type)}`);
  }

  const requestId = raw.requestId;
  if (isAckRequired(type)) {
    if (typeof requestId !== 'string' || requestId.length === 0 || requestId.length > 128) {
      return fail(`${type} requires requestId (1..128 chars)`);
    }
  }
  const rid = typeof requestId === 'string' ? requestId : '';

  switch (type as HostCommandType) {
    case 'hello': {
      const supports = Array.isArray(raw.supports)
        ? raw.supports.filter(isFiniteNumber).slice(0, 8)
        : undefined;
      const msg: HostHello = { __web4d: 'host', v, type: 'hello', requestId: rid };
      if (typeof raw.host === 'string') msg.host = raw.host.slice(0, 64);
      if (supports && supports.length) msg.supports = supports;
      return { ok: true, value: msg };
    }
    case 'ping':
      // 探活不带 requestId，也不回 ack；播放器侧以一条 ready 事件应答
      return { ok: true, value: { __web4d: 'host', v, type: 'ping' } };
    case 'frame': {
      if (!isFiniteNumber(raw.t)) return fail('frame requires numeric t');
      const msg: HostFrame = { __web4d: 'host', v, type: 'frame', t: raw.t };
      if (isFiniteNumber(raw.view)) msg.view = raw.view;
      if (typeof raw.playing === 'boolean') msg.playing = raw.playing;
      return { ok: true, value: msg };
    }
    case 'seek': {
      if (!isFiniteNumber(raw.t)) return fail('seek requires numeric t');
      return { ok: true, value: { __web4d: 'host', v, type: 'seek', t: raw.t, requestId: rid } };
    }
    case 'play':
      return { ok: true, value: { __web4d: 'host', v, type: 'play', requestId: rid } };
    case 'pause':
      return { ok: true, value: { __web4d: 'host', v, type: 'pause', requestId: rid } };
    case 'setView': {
      if (!isFiniteNumber(raw.view)) return fail('setView requires numeric view');
      return { ok: true, value: { __web4d: 'host', v, type: 'setView', view: raw.view, requestId: rid } };
    }
    case 'resetView':
      return { ok: true, value: { __web4d: 'host', v, type: 'resetView', requestId: rid } };
    case 'setRotation': {
      if (!isRotationPreset(raw.preset)) return fail('setRotation requires a known preset');
      return { ok: true, value: { __web4d: 'host', v, type: 'setRotation', preset: raw.preset, requestId: rid } };
    }
    case 'resize': {
      if (!isFiniteNumber(raw.width) || !isFiniteNumber(raw.height)) {
        return fail('resize requires numeric width/height');
      }
      const msg: HostResize = {
        __web4d: 'host', v, type: 'resize',
        width: Math.max(1, raw.width), height: Math.max(1, raw.height),
      };
      if (isFiniteNumber(raw.dpr) && raw.dpr > 0) msg.dpr = raw.dpr;
      return { ok: true, value: msg };
    }
    case 'snapshot': {
      const msg: HostSnapshot = { __web4d: 'host', v, type: 'snapshot', requestId: rid };
      if (isFiniteNumber(raw.scale)) msg.scale = Math.min(1, Math.max(0.05, raw.scale));
      return { ok: true, value: msg };
    }
    case 'dispose':
      return { ok: true, value: { __web4d: 'host', v, type: 'dispose', requestId: rid } };
    default:
      return fail(`unhandled type: ${type}`);
  }
}

// ---------------------------------------------------------------------------
// 播放器 → 宿主事件
// ---------------------------------------------------------------------------

/** 播放器上报的能力集。宿主据此决定 UI，不要靠猜。 */
export interface Capabilities {
  protocolVersion: number;
  /** 播放器构建版本（人类可读），用于报表/排查 */
  viewer: string;
  /** 有没有可用的 WebGPU 设备（false ⇒ 只会发 E_NO_WEBGPU，其它能力都不作数） */
  webgpu: boolean;
  /** 是否支持 motion.bin 原生 4D GPU 求值（seek 只改 uniform） */
  native4d: boolean;
  /** 是否能被宿主接管相机（setView/resetView） */
  cameraControl: boolean;
  /** 是否能截图 */
  snapshot: boolean;
  /** 支持的资产格式（扩展名，小写，不含点） */
  formats: string[];
  /** 能否被 orientation 预设纠正（来自 FIX_TABLE / ROT_PRESETS）*/
  rotation: boolean;
  /** 播放器监听的 origin 白名单模式：'locked' 只认同源/显式列表，'open' 任何父窗口都能驱动 */
  originPolicy: 'locked' | 'open';
  /**
   * 播放器品牌指纹（32 位小写十六进制）。宿主可用它断言「连的是谁的播放器」。
   *
   * **这不是鉴权**：指纹写在公开的 JS 里，改一行就能冒充。它的价值是排查与统计
   * （多租户环境里区分是哪个部署在报错），不能让业务逻辑依赖它做授权判断。
   */
  brand: string;
}

export interface ViewerHelloAck {
  __web4d: 'viewer';
  v: number;
  type: 'capabilities';
  requestId: string;
  capabilities: Capabilities;
}

export interface AssetInfo {
  /** 播放器实际加载的主资产 URL */
  main: string;
  motion?: string;
  /** 资产时域长度（秒） */
  duration: number;
  name: string;
  /** 'native4d' = GPU 求值；'static' = 只有静态基准（原生 4D 挂载失败时的降级）；
   *  'static-3dgs-sequence' = Mode C 逐帧静态 3DGS，按时间轴切换可见帧 */
  backend: 'native4d' | 'static' | 'static-3dgs-sequence';
}

export interface ViewerReady {
  __web4d: 'viewer';
  v: number;
  type: 'ready';
  asset: AssetInfo;
  pointCount: number;
}

export interface ViewerProgress {
  __web4d: 'viewer';
  v: number;
  type: 'progress';
  phase: 'init' | 'download' | 'infer' | 'attach' | 'done';
  /** 0..1 */
  ratio: number;
  message?: string;
}

export interface ViewerAck {
  __web4d: 'viewer';
  v: number;
  type: 'ack';
  requestId: string;
  result?: unknown;
}

export interface ViewerError {
  __web4d: 'viewer';
  v: number;
  type: 'error';
  code: ErrorCode;
  message: string;
  /** 有就带：让宿主能把错误对上是哪条命令 */
  requestId?: string;
}

export interface ViewerTime {
  __web4d: 'viewer';
  v: number;
  type: 'time';
  /** 归一化 [0,1) */
  t: number;
}

export interface ViewerStats {
  __web4d: 'viewer';
  v: number;
  type: 'stats';
  fps: number;
  /** 当前正在显示的高斯基元数（可能随门控变化） */
  activePoints?: number;
}

export interface ViewerWarn {
  __web4d: 'viewer';
  v: number;
  type: 'warn';
  message: string;
}

export interface ViewerDisposed {
  __web4d: 'viewer';
  v: number;
  type: 'disposed';
}

export type ViewerEvent =
  | ViewerHelloAck
  | ViewerReady
  | ViewerProgress
  | ViewerAck
  | ViewerError
  | ViewerTime
  | ViewerStats
  | ViewerWarn
  | ViewerDisposed;

const VIEWER_TYPES: readonly string[] = [
  'capabilities', 'ready', 'progress', 'ack', 'error', 'time', 'stats', 'warn', 'disposed',
];

export function validateViewerEvent(raw: unknown): Validation<ViewerEvent> {
  if (!isPlainObject(raw)) return fail('not an object');
  if (raw[NAMESPACE] !== 'viewer') return fail('namespace is not viewer');
  if (!isFiniteNumber(raw.v)) return fail('missing numeric v');
  const type = raw.type;
  if (typeof type !== 'string' || !VIEWER_TYPES.includes(type)) {
    return fail(`unknown event type: ${String(type)}`);
  }
  const v = raw.v;

  switch (type as ViewerEvent['type']) {
    case 'capabilities': {
      if (typeof raw.requestId !== 'string') return fail('capabilities requires requestId');
      const caps = validateCapabilities(raw.capabilities);
      if (!caps) return fail('capabilities payload invalid');
      return { ok: true, value: { __web4d: 'viewer', v, type: 'capabilities', requestId: raw.requestId, capabilities: caps } };
    }
    case 'ready': {
      const asset = validateAssetInfo(raw.asset);
      if (!asset) return fail('ready requires valid asset');
      if (!isFiniteNumber(raw.pointCount) || raw.pointCount < 0) return fail('ready requires pointCount');
      return { ok: true, value: { __web4d: 'viewer', v, type: 'ready', asset, pointCount: raw.pointCount } };
    }
    case 'progress': {
      if (!isFiniteNumber(raw.ratio)) return fail('progress requires ratio');
      const phase = typeof raw.phase === 'string' ? raw.phase : 'init';
      const known = ['init', 'download', 'infer', 'attach', 'done'];
      const out: ViewerProgress = {
        __web4d: 'viewer', v, type: 'progress',
        phase: (known.includes(phase) ? phase : 'init') as ViewerProgress['phase'],
        ratio: Math.min(1, Math.max(0, raw.ratio)),
      };
      if (typeof raw.message === 'string') out.message = raw.message.slice(0, 200);
      return { ok: true, value: out };
    }
    case 'ack': {
      if (typeof raw.requestId !== 'string') return fail('ack requires requestId');
      return { ok: true, value: { __web4d: 'viewer', v, type: 'ack', requestId: raw.requestId, result: raw.result } };
    }
    case 'error': {
      if (!isErrorCode(raw.code)) return fail('error requires a known code');
      const out: ViewerError = {
        __web4d: 'viewer', v, type: 'error',
        code: raw.code,
        message: typeof raw.message === 'string' ? raw.message.slice(0, 500) : describeErrorCode(raw.code),
      };
      if (typeof raw.requestId === 'string') out.requestId = raw.requestId;
      return { ok: true, value: out };
    }
    case 'time': {
      if (!isFiniteNumber(raw.t)) return fail('time requires numeric t');
      return { ok: true, value: { __web4d: 'viewer', v, type: 'time', t: raw.t } };
    }
    case 'stats': {
      if (!isFiniteNumber(raw.fps)) return fail('stats requires fps');
      const out: ViewerStats = { __web4d: 'viewer', v, type: 'stats', fps: raw.fps };
      if (isFiniteNumber(raw.activePoints)) out.activePoints = raw.activePoints;
      return { ok: true, value: out };
    }
    case 'warn':
      return {
        ok: true,
        value: {
          __web4d: 'viewer', v, type: 'warn',
          message: typeof raw.message === 'string' ? raw.message.slice(0, 500) : '',
        },
      };
    case 'disposed':
      return { ok: true, value: { __web4d: 'viewer', v, type: 'disposed' } };
    default:
      return fail(`unhandled event type: ${type}`);
  }
}

const KNOWN_FORMATS = ['4dgs', 'onnx', 'ftgs.ply', 'ply', 'spz', 'splat', 'sog'];

export function validateCapabilities(raw: unknown): Capabilities | null {
  if (!isPlainObject(raw)) return null;
  if (!isFiniteNumber(raw.protocolVersion)) return null;
  const bool = (x: unknown): boolean => x === true;
  const formats = Array.isArray(raw.formats)
    ? raw.formats.filter((f): f is string => typeof f === 'string' && KNOWN_FORMATS.includes(f))
    : [];
  return {
    protocolVersion: raw.protocolVersion,
    viewer: typeof raw.viewer === 'string' ? raw.viewer : 'unknown',
    webgpu: bool(raw.webgpu),
    native4d: bool(raw.native4d),
    cameraControl: bool(raw.cameraControl),
    snapshot: bool(raw.snapshot),
    formats,
    rotation: bool(raw.rotation),
    originPolicy: raw.originPolicy === 'open' ? 'open' : 'locked',
    // 缺省时给空串而不是 BRAND_ID：宿主必须能区分「对方没说」与「对方说了同一个」，
    // 偷偷填默认值会让「连到别人的播放器」看起来也像正版。
    brand: typeof raw.brand === 'string' ? raw.brand : '',
  };
}

export function validateAssetInfo(raw: unknown): AssetInfo | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.main !== 'string' || !raw.main) return null;
  if (!isFiniteNumber(raw.duration) || raw.duration <= 0) return null;
  const backend = raw.backend === 'native4d'
    ? 'native4d'
    : raw.backend === 'static-3dgs-sequence'
      ? 'static-3dgs-sequence'
      : 'static';
  const out: AssetInfo = {
    main: raw.main,
    duration: raw.duration,
    name: typeof raw.name === 'string' ? raw.name : raw.main.split('/').pop() ?? 'asset',
    backend,
  };
  if (typeof raw.motion === 'string' && raw.motion) out.motion = raw.motion;
  return out;
}

// ---------------------------------------------------------------------------
// 数值口径（两端必须一致，否则「同一时刻」在两边不是一个时刻）
// ---------------------------------------------------------------------------

/** 归一化时间：任何有限数都 wrap 到 [0,1)；非有限数→0。**不抛错**（宿主时钟抖动不该中断播放） */
export function normalizeTime(t: number): number {
  if (!Number.isFinite(t)) return 0;
  return ((t % 1) + 1) % 1;
}

/** 归一化视角：[0,1] 夹紧 */
export function clampView(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.min(1, Math.max(0, v));
}

/** 归一化时间 → 资产时域秒数（原生 4D 的 Time4D uniform 要秒） */
export function timeToSeconds(t: number, duration: number): number {
  return normalizeTime(t) * (Number.isFinite(duration) && duration > 0 ? duration : 1);
}

// ---------------------------------------------------------------------------
// 版本协商
// ---------------------------------------------------------------------------

/**
 * v1 的策略：**精确相等**。协议还在冻结期，任何不兼容都直接判 E_VERSION，
 * 不允许「宽容解析」——宽容会让不兼容静默变成绩效异常，比报错难查十倍。
 * 未来要并存多版本时，走 `hello.supports` 数组协商（字段已预留）。
 */
export function isVersionCompatible(v: number): boolean {
  return v === PROTOCOL_VERSION;
}

/**
 * 构造播放器侧 URL：所有嵌入所需的参数都从这里出，避免宿主各自拼字符串拼错。
 * 与 web4d-boot.ts 的解析端（`?embed=1&asset=&motion=&duration=&fix=`）严格对称。
 */
export function buildViewerUrl(base: string, opts: {
  asset: string;
  motion?: string;
  duration: number;
  fix?: FixKey;
  hostOrigin?: string;
  /** 分段流式清单（v1）；播放器会按清单 URL 解析段路径，可传签名 URL */
  seq?: string;
  subs?: string;
  audio?: string;
  /** 单段窗口秒数（清单不可用时的回退窗口） */
  window?: number;
  count?: string;
  cam?: [number, number, number];
  sh?: string;
  orbit?: boolean;
}): string {
  const url = new URL(base, typeof location !== 'undefined' ? location.href : 'http://localhost/');
  const q = url.searchParams;
  q.set('embed', '1');
  q.set('asset', opts.asset);
  if (opts.motion) q.set('motion', opts.motion);
  q.set('duration', String(opts.duration));
  if (opts.fix) q.set('fix', opts.fix);
  if (opts.seq) q.set('seq', opts.seq);
  if (opts.subs) q.set('subs', opts.subs);
  if (opts.audio) q.set('audio', opts.audio);
  if (opts.window && opts.window > 0) q.set('window', String(opts.window));
  if (opts.count) q.set('count', opts.count);
  if (opts.cam) q.set('cam', opts.cam.join(','));
  if (opts.sh) q.set('sh', opts.sh);
  if (opts.orbit !== undefined) q.set('orbit', opts.orbit ? '1' : '0');
  if (opts.hostOrigin) q.set('hostOrigin', opts.hostOrigin);
  return url.toString();
}
