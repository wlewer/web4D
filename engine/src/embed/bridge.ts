/**
 * 播放器侧桥（viewer ↔ 宿主）
 * ================================================================
 *
 * 职责边界很窄：**只做协议**（校验 / 版本 / origin / 回执 / 事件），
 * 不碰渲染、不碰相机。真正的动作由 `handlers` 注入，这样：
 *   - 桥可以在没有 WebGPU 的 Node/CI 里用假 handlers 单测；
 *   - web4d-boot.ts 改渲染时不需要动协议，改协议时不需要碰渲染。
 *
 * 三条安全规则（都在 `dispatch` 之前，任何一条不满足就**丢弃且不回执**）：
 *   1. `e.source === window.parent` —— 只跟自己的父窗口说话，兄弟 iframe 一律无视；
 *   2. origin ∈ 白名单 —— 白名单来自 `?hostOrigin=` > `document.referrer` > 兜底 '*'；
 *      兜底为 '*' 时判 `originPolicy: 'open'`，并**在 capabilities 里如实上报**，
 *      让宿主能自己决定要不要继续（同时 console.warn 一次，不刷屏）；
 *   3. 结构校验 —— `validateHostCommand` 白名单拷贝，未知字段丢弃。
 *
 * 为什么不回「被拒绝」的消息：给未授权方回错误等于确认「这里有个播放器且我会回话」。
 * 宿主侧表现为超时（E_TIMEOUT）；白名单配错时 viewer 会打一条 warn，那才是排查入口。
 */

import {
  NAMESPACE,
  PROTOCOL_VERSION,
  describeErrorCode,
  isVersionCompatible,
  validateHostCommand,
  type AssetInfo,
  type Capabilities,
  type ErrorCode,
  type HostCommand,
  type RotationPreset,
  type ViewerEvent,
} from './protocol';

export interface BridgeHandlers {
  /** seek 到归一化时间；返回实际生效的时间（可能被 clamp/wrap） */
  seek(t: number): number;
  /** 启动播放器自己的时钟（宿主不驱动时用）；返回是否在播放 */
  play(): boolean;
  pause(): boolean;
  /** 归一化视角；false = 当前没有相机可控制 */
  setView(view: number): boolean;
  resetView(): boolean;
  setRotation(preset: RotationPreset): boolean;
  /** 截图；取不到内容必须抛 `{code:'E_SNAPSHOT_BLANK'}`，不能返回空图 */
  snapshot(scale: number): Promise<{ dataUrl: string; width: number; height: number }>;
  /** 实时指标，桥按 `statsIntervalMs` 采样上报 */
  getStats(): { fps: number; activePoints?: number };
  /** 当前已加载的资产；未就绪返回 null（`hello` 就不会附带 ready） */
  getAsset(): AssetInfo | null;
  getCapabilities(): Omit<Capabilities, 'originPolicy'>;
  dispose(): void;
}

export interface BridgeOptions {
  /** 显式白名单（骨架 origin，如 https://app.example.com）；省略则按 referrer 推导 */
  allowedOrigins?: string[];
  handlers: BridgeHandlers;
  log?: (msg: string, level?: 'info' | 'warn' | 'error') => void;
  /** 指标上报间隔，0 = 关闭 */
  statsIntervalMs?: number;
}

export interface Bridge {
  /** 推送一条事件给宿主（ready/progress/warn/error/time…） */
  notify(event: Record<string, unknown> & { type: string }): void;
  /** 错误专用：自动补中文文案 */
  notifyError(code: ErrorCode, message?: string, requestId?: string): void;
  readonly originPolicy: 'locked' | 'open';
  readonly allowedOrigins: readonly string[];
  /** 已完成握手的协议版本；未握手 = 0 */
  readonly negotiatedVersion: number;
  /** 宿主是否接管了时间（收到过 frame）；用于 UI 提示与时钟让位 */
  readonly hostDriven: boolean;
  destroy(): void;
}

function normalizeOrigin(x: string): string {
  const s = x.trim();
  if (!s || s === '*') return '*';
  try {
    return new URL(s).origin;
  } catch {
    return s; // 允许裸协议头做精确匹配，如 file://
  }
}

function resolveOrigins(explicit?: string[]): { list: string[]; policy: 'locked' | 'open' } {
  if (explicit && explicit.length) {
    const list = explicit.map(normalizeOrigin).filter(Boolean);
    if (list.length) return { list, policy: list.includes('*') ? 'open' : 'locked' };
  }
  let query = '';
  try {
    query = new URLSearchParams(location.search).get('hostOrigin') ?? '';
  } catch {
    query = '';
  }
  if (query) {
    const list = query.split(',').map(normalizeOrigin).filter(Boolean);
    if (list.length) return { list, policy: list.includes('*') ? 'open' : 'locked' };
  }
  // referrer 是「实际把我嵌进去的那个人」，比写死更贴合；隐私设置下可能为空
  let ref = '';
  try {
    ref = document.referrer;
  } catch {
    ref = '';
  }
  if (ref) {
    try {
      return { list: [new URL(ref).origin], policy: 'locked' };
    } catch {
      /* 解析失败走兜底 */
    }
  }
  return { list: ['*'], policy: 'open' };
}

export function createBridge(opts: BridgeOptions): Bridge {
  const log =
    opts.log ??
    ((m, level) => {
      if (level === 'error') console.error('[web4d-bridge]', m);
      else if (level === 'warn') console.warn('[web4d-bridge]', m);
      else console.log('[web4d-bridge]', m);
    });

  const { list, policy } = resolveOrigins(opts.allowedOrigins);

  if (policy === 'open') {
    log(
      '没有可用的 origin 白名单（?hostOrigin= 与 document.referrer 都为空）→ 任何父窗口都能驱动本播放器。'
        + '生产环境请给 iframe 加 ?hostOrigin=https://你的域名，或给宿主 SDK 传 allowedOrigins',
      'warn',
    );
  } else {
    log(`origin 白名单已启用：${list.join(', ')}`);
  }

  let negotiated = 0;
  let warnedOrigin = false;
  let warnedLegacy = false;
  let disposed = false;
  let localPlaying = false;
  let hostDriven = false;
  const isEmbedded = typeof window !== 'undefined' && window.parent !== window;

  /** 精确投递：白名单只有 '*' 时才用 '*'，否则按第一条精确匹配 */
  const targetOrigin = (): string => (list.includes('*') ? '*' : list[0]);

  function post(event: Record<string, unknown>): void {
    if (disposed || !isEmbedded) return; // 独立窗口：没有宿主，事件静默丢弃
    try {
      window.parent.postMessage({ [NAMESPACE]: 'viewer', v: PROTOCOL_VERSION, ...event }, targetOrigin());
    } catch (e) {
      log(`postMessage 失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    }
  }

  function notifyError(code: ErrorCode, message?: string, requestId?: string): void {
    post({
      type: 'error',
      code,
      message: message ?? describeErrorCode(code),
      ...(requestId ? { requestId } : {}),
    });
  }

  function requestIdOf(cmd: HostCommand): string | undefined {
    return 'requestId' in cmd ? cmd.requestId : undefined;
  }

  async function dispatch(cmd: HostCommand): Promise<void> {
    const h = opts.handlers;
    switch (cmd.type) {
      case 'hello': {
        negotiated = PROTOCOL_VERSION;
        const caps: Capabilities = { ...h.getCapabilities(), originPolicy: policy };
        post({ type: 'capabilities', requestId: cmd.requestId, capabilities: caps });
        const asset = h.getAsset();
        // 已经加载完的播放器要顺手补一条 ready，宿主不必再等下一次加载
        if (asset) post({ type: 'ready', asset, pointCount: h.getStats().activePoints ?? 0 });
        break;
      }
      case 'ping': {
        // v0 宿主探活（frontend/Player.tsx 在 iframe onLoad 时发）。
        // 未就绪时什么都不回：播放器加载完会自己发 ready，宿主不会漏；
        // 已经就绪就补一条 ready，等同于 hello 的"顺手补发"。
        const asset = h.getAsset();
        if (asset) post({ type: 'ready', asset, pointCount: h.getStats().activePoints ?? 0 });
        break;
      }
      case 'frame': {
        hostDriven = true;
        // 宿主接管时间 ⇒ 播放器自己的时钟必须让位，否则两套时钟互相拉扯（这是 v0 的隐性 bug 源）
        if (localPlaying) {
          h.pause();
          localPlaying = false;
        }
        h.seek(cmd.t);
        if (cmd.view !== undefined) h.setView(cmd.view);
        break; // 高频状态同步，不回执
      }
      case 'seek': {
        const t = h.seek(cmd.t);
        post({ type: 'ack', requestId: cmd.requestId, result: { t } });
        break;
      }
      case 'play': {
        localPlaying = h.play();
        post({ type: 'ack', requestId: cmd.requestId, result: { playing: localPlaying } });
        break;
      }
      case 'pause': {
        localPlaying = h.pause();
        post({ type: 'ack', requestId: cmd.requestId, result: { playing: localPlaying } });
        break;
      }
      case 'setView': {
        if (h.setView(cmd.view)) post({ type: 'ack', requestId: cmd.requestId, result: { view: cmd.view } });
        else notifyError('E_UNSUPPORTED', '相机尚未就绪或不支持接管', cmd.requestId);
        break;
      }
      case 'resetView': {
        if (h.resetView()) post({ type: 'ack', requestId: cmd.requestId });
        else notifyError('E_UNSUPPORTED', '相机尚未就绪', cmd.requestId);
        break;
      }
      case 'setRotation': {
        if (h.setRotation(cmd.preset)) post({ type: 'ack', requestId: cmd.requestId, result: { preset: cmd.preset } });
        else notifyError('E_UNSUPPORTED', '模型尚未加载，无法调整朝向', cmd.requestId);
        break;
      }
      case 'resize':
        // 画布跟随 iframe 尺寸由引擎自己的 resize 处理；这里只留痕给诊断
        log(`宿主上报尺寸 ${Math.round(cmd.width)}×${Math.round(cmd.height)}${cmd.dpr ? ` @${cmd.dpr}x` : ''}`);
        break;
      case 'snapshot': {
        try {
          post({ type: 'ack', requestId: cmd.requestId, result: await h.snapshot(cmd.scale ?? 1) });
        } catch (e) {
          const code = (e as { code?: ErrorCode })?.code ?? 'E_SNAPSHOT_BLANK';
          notifyError(code, e instanceof Error ? e.message : String(e), cmd.requestId);
        }
        break;
      }
      case 'dispose': {
        post({ type: 'ack', requestId: cmd.requestId });
        disposed = true;
        h.dispose();
        post({ type: 'disposed' });
        break;
      }
      default:
        break;
    }
  }

  function onMessage(e: MessageEvent): void {
    if (disposed) return;
    // 规则 1：只认父窗口（兄弟 iframe / 自己发给自己的消息一律丢）
    if (typeof window === 'undefined' || window.parent !== e.source) return;

    const raw = e.data as Record<string, unknown> | null;
    if (!raw || raw[NAMESPACE] !== 'host') return;

    // 规则 2：origin
    if (!list.includes('*') && !list.includes(normalizeOrigin(e.origin))) {
      if (!warnedOrigin) {
        warnedOrigin = true;
        log(
          `拒绝来自 ${e.origin} 的消息（白名单：${list.join(', ')}）。`
            + `如果这是你的宿主，请给 iframe 加 ?hostOrigin=${e.origin}，或给宿主 SDK 传 allowedOrigins`,
          'warn',
        );
      }
      return;
    }

    // 规则 3：结构
    const checked = validateHostCommand(raw);
    if (!checked.ok) {
      const rid = typeof raw.requestId === 'string' ? raw.requestId : undefined;
      notifyError('E_BAD_COMMAND', checked.reason, rid);
      log(`丢弃非法命令：${checked.reason}`, 'warn');
      return;
    }

    const cmd = checked.value;
    if (raw.v === undefined && !warnedLegacy) {
      warnedLegacy = true;
      log('收到没有 v 字段的旧版宿主消息，按 v1 处理（兼容窗口；建议宿主升级并显式带 v）', 'warn');
    }
    if (!isVersionCompatible(cmd.v)) {
      notifyError(
        'E_VERSION',
        `协议版本不兼容：宿主 v${cmd.v}，播放器 v${PROTOCOL_VERSION}`,
        requestIdOf(cmd),
      );
      return;
    }

    void dispatch(cmd).catch((e) => {
      const msg = e instanceof Error ? e.message : String(e);
      log(`命令 ${cmd.type} 执行失败：${msg}`, 'error');
      notifyError('E_UNSUPPORTED', msg, requestIdOf(cmd));
    });
  }

  if (typeof window !== 'undefined') window.addEventListener('message', onMessage);

  let statsTimer = 0;
  const statsMs = opts.statsIntervalMs ?? 1000;
  if (statsMs > 0 && typeof window !== 'undefined') {
    statsTimer = window.setInterval(() => {
      if (disposed || !isEmbedded) return;
      if (!opts.handlers.getAsset()) return; // 还没加载完，不上报假指标
      const s = opts.handlers.getStats();
      post({ type: 'stats', fps: Math.round(s.fps * 10) / 10, activePoints: s.activePoints });
    }, statsMs);
  }

  return {
    notify(event) {
      post(event);
    },
    notifyError,
    originPolicy: policy,
    allowedOrigins: list,
    get negotiatedVersion() {
      return negotiated;
    },
    get hostDriven() {
      return hostDriven;
    },
    destroy() {
      disposed = true;
      if (statsTimer) clearInterval(statsTimer);
      if (typeof window !== 'undefined') window.removeEventListener('message', onMessage);
    },
  };
}
