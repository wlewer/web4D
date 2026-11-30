/**
 * `<web4d-player>` 自定义元素
 * ================================================================
 *
 * 这是「插件」最省事的一档：宿主哪怕不是 Vue/React，只要 `<script type="module">`
 * 引一次，就能用一个标签嵌 4D 高斯视频。
 *
 * ```html
 * <web4d-player
 *   src="/api/assets/wedding.4dgs" motion="/api/assets/wedding.motion.bin"
 *   duration="11" controls autoplay
 *   style="height:480px"></web4d-player>
 * ```
 *
 * 为什么用 Shadow DOM：
 *   - 宿主页面的 `*` 选择器、`input` 全局样式、`box-sizing` 重置会污染播放器控件
 *     （本项目自己的宿主页就踩过：宿主给 `input` 加了 `accent-color` + 高度，
 *     把时间轴压成 2px）。Shadow DOM 是唯一不需要宿主配合的隔离方式。
 *   - 反过来也保护宿主：播放器的样式一条都不会漏出去。
 *
 * 降级：`<slot name="fallback">` 里放宿主自己的海报/提示，播放器报错或没 WebGPU 时
 * 自动显示（不是替换掉，宿主可以放 `<video>` 做真降级）。
 */

import { describeErrorCode, isFixKey, type ErrorCode, type FixKey } from './protocol';
import { Web4DError, Web4DPlayer, type PlayerState } from './host-sdk';

const TAG = 'web4d-player';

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

const fmt = (sec: number): string => {
  const s = Math.max(0, sec);
  return `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
};

/**
 * 基类**惰性**取：`class X extends HTMLElement` 写在顶层会让整个模块在
 * 无 DOM 环境（Node / Next.js SSR / Nuxt SSR）import 阶段直接 ReferenceError。
 * 一个「宿主装进来就崩」的插件是不能用的，所以这里降级成一个空基类，
 * 真正注册仍然由 `defineWeb4DPlayer()` 在 `customElements` 存在时才做。
 */
const ElementBase: typeof HTMLElement =
  typeof HTMLElement !== 'undefined' ? HTMLElement : (class {} as unknown as typeof HTMLElement);

export class Web4DPlayerElement extends ElementBase {
  static get observedAttributes(): string[] {
    return ['src', 'motion', 'duration', 'name', 'fix'];
  }

  private root: ShadowRoot;
  private stage: HTMLDivElement | null = null;
  private overlay: HTMLDivElement | null = null;
  private overlayMsg: HTMLDivElement | null = null;
  private bar: HTMLDivElement | null = null;
  private playBtn: HTMLButtonElement | null = null;
  private slider: HTMLInputElement | null = null;
  private tc: HTMLSpanElement | null = null;

  private player: Web4DPlayer | null = null;
  private booting = false;
  private offs: Array<() => void> = [];
  private scrubbing = false;

  constructor() {
    super();
    this.root = this.attachShadow({ mode: 'open' });
  }

  get instance(): Web4DPlayer | null {
    return this.player;
  }

  get state(): PlayerState {
    return this.player?.getState() ?? (this.booting ? 'connecting' : 'idle');
  }

  connectedCallback(): void {
    this.render();
    this.attributeChangedCallback('src', null, this.getAttribute('src'));
  }

  disconnectedCallback(): void {
    // 元素被移动会先 disconnect 再 connect：用微任务区分「真被移除」和「只是挪位置」
    queueMicrotask(() => {
      if (!this.isConnected) this.teardown();
    });
  }

  attributeChangedCallback(name: string, oldV: string | null, newV: string | null): void {
    if (name !== 'src' && oldV === newV) return;
    if (!this.isConnected || !this.stage) return;
    if (!this.getAttribute('src')) return;
    void this.boot();
  }

  // -------------------------------------------------------------------------

  private render(): void {
    if (this.stage) return;
    const style = document.createElement('style');
    style.textContent = STYLE;

    const stage = document.createElement('div');
    stage.className = 'stage';
    stage.setAttribute('part', 'stage');
    // 降级内容先放进来（slot 内容始终在最底层，overlay 覆盖在上面）
    const slot = document.createElement('slot');
    slot.name = 'fallback';
    stage.appendChild(slot);

    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    const spinner = document.createElement('div');
    spinner.className = 'spinner';
    const msg = document.createElement('div');
    msg.className = 'msg';
    msg.textContent = '正在加载 4D 资产…';
    overlay.append(spinner, msg);

    const bar = document.createElement('div');
    bar.className = 'bar';
    bar.setAttribute('part', 'controls');
    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.textContent = '▶';
    playBtn.setAttribute('aria-label', '播放/暂停');
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.min = '0';
    slider.max = '1';
    slider.step = '0.001';
    slider.value = '0';
    const tc = document.createElement('span');
    tc.className = 'tc';
    tc.textContent = '0:00.0';
    bar.append(playBtn, slider, tc);

    playBtn.addEventListener('click', () => {
      if (!this.player) return;
      if (this.player.isPlaying) this.player.pause();
      else this.player.play();
      this.syncPlayBtn();
    });
    slider.addEventListener('pointerdown', () => {
      this.scrubbing = true;
      this.player?.pause();
      this.syncPlayBtn();
    });
    slider.addEventListener('input', () => {
      this.player?.setTime(Number(slider.value));
      this.updateTimeLabel(Number(slider.value));
    });
    slider.addEventListener('change', () => {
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

  private assetSpec(): { main: string; motion?: string; duration: number; name?: string; fix?: FixKey } | null {
    const main = this.getAttribute('src');
    if (!main) return null;
    const durAttr = Number(this.getAttribute('duration'));
    const duration = Number.isFinite(durAttr) && durAttr > 0 ? durAttr : 8;
    if (!Number.isFinite(durAttr) || durAttr <= 0) {
      console.warn(`[${TAG}] 缺少合法的 duration 属性，按 8 秒处理；这会让时间轴秒数显示不准`);
    }
    const fixRaw = this.getAttribute('fix');
    const spec: { main: string; motion?: string; duration: number; name?: string; fix?: FixKey } = { main, duration };
    const motion = this.getAttribute('motion');
    if (motion) spec.motion = motion;
    const name = this.getAttribute('name');
    if (name) spec.name = name;
    if (isFixKey(fixRaw)) spec.fix = fixRaw;
    return spec;
  }

  /** 供宿主主动触发重连（例如签名 URL 过期后换了 src） */
  async reload(): Promise<void> {
    this.teardown();
    this.render();
    await this.boot();
  }

  private async boot(): Promise<void> {
    const spec = this.assetSpec();
    if (!spec || this.booting) return;
    this.booting = true;

    this.teardown();
    this.render();
    this.showOverlay('正在加载 4D 资产…');

    const origin = this.getAttribute('origin') ?? undefined;
    const viewerUrl = this.getAttribute('viewer-url') ?? undefined;

    try {
      const player = await Web4DPlayer.create({
        container: this.stage as HTMLDivElement,
        asset: spec,
        ...(viewerUrl ? { viewerUrl } : {}),
        ...(origin ? { allowedOrigins: origin.split(',').map((s) => s.trim()).filter(Boolean) } : {}),
        hostName: 'web4d-player-element',
        timeoutMs: Number(this.getAttribute('timeout')) || 20000,
        speed: Number(this.getAttribute('speed')) || 1,
        loop: this.getAttribute('loop') !== 'false',
      });
      this.player = player;
      this.bind(player);
      this.hideOverlay();
      this.syncPlayBtn();
      this.dispatchEvent(new CustomEvent('web4d-ready', {
        detail: { asset: player.getAsset(), pointCount: player.getPointCount(), capabilities: player.getCapabilities() },
        bubbles: true, composed: true,
      }));
      if (this.hasAttribute('autoplay')) player.play();
      this.syncPlayBtn();
    } catch (e) {
      const code: ErrorCode = e instanceof Web4DError ? e.code : 'E_ASSET_FETCH';
      const text = e instanceof Error ? e.message : String(e);
      this.showOverlay(`${describeErrorCode(code)}${text ? ` · ${text}` : ''}`, true);
      this.dispatchEvent(new CustomEvent('web4d-error', {
        detail: { code, message: text }, bubbles: true, composed: true,
      }));
    } finally {
      this.booting = false;
    }
  }

  private bind(player: Web4DPlayer): void {
    this.offs.push(player.on('progress', ({ phase, ratio, message }) => {
      this.showOverlay(`${phase} ${(ratio * 100).toFixed(0)}%${message ? ` · ${message}` : ''}`);
    }));
    this.offs.push(player.on('time', ({ t, seconds }) => {
      if (this.scrubbing) return;
      if (this.slider) this.slider.value = String(t);
      this.updateTimeLabel(seconds);
    }));
    this.offs.push(player.on('state', ({ state }) => {
      if (state === 'ready') this.hideOverlay();
      if (state === 'disposed') this.showOverlay('播放器已释放');
    }));
    this.offs.push(player.on('error', ({ code, message }) => {
      this.showOverlay(`${describeErrorCode(code)} · ${message}`, true);
    }));
    this.offs.push(player.on('stats', () => { /* 保留：宿主可用 web4d-stats 事件订阅 */ }));
  }

  private syncPlayBtn(): void {
    if (!this.playBtn || !this.player) return;
    this.playBtn.textContent = this.player.isPlaying ? '⏸' : '▶';
  }

  private updateTimeLabel(seconds: number): void {
    if (!this.tc) return;
    const dur = this.player?.getAsset()?.duration ?? Number(this.getAttribute('duration')) ?? 0;
    this.tc.textContent = `${fmt(seconds)} / ${fmt(dur)}`;
  }

  private showOverlay(text: string, isError = false): void {
    if (!this.overlay || !this.overlayMsg) return;
    this.overlay.hidden = false;
    this.overlayMsg.textContent = text;
    this.overlayMsg.classList.toggle('err', isError);
  }

  private hideOverlay(): void {
    if (this.overlay) this.overlay.hidden = true;
  }

  private teardown(): void {
    for (const off of this.offs) off();
    this.offs = [];
    if (this.player) {
      this.player.dispose();
      this.player = null;
    }
    this.stage?.querySelectorAll('iframe').forEach((f) => f.remove());
  }
}

/** 注册元素；重复注册不报错（多份 bundle 共存时很常见） */
export function defineWeb4DPlayer(tag = TAG): void {
  if (typeof customElements === 'undefined') return;
  if (customElements.get(tag)) return;
  customElements.define(tag, Web4DPlayerElement);
}
