/**
 * 双语字幕覆盖层（离线预生成 JSON，随音频时钟逐帧对齐）。
 *
 * 设计取舍：4DGS 是预录内容，离线 ASR+翻译比在线流式更稳（首帧即全量、可人工校对、
 * 断网可用）；在线流式只适用于实时麦克风，延迟与错字不可控。
 */
export interface SubtitleCue {
  start: number;
  end: number;
  zh?: string;
  en?: string;
  music?: boolean;
}
interface SubsFile {
  schema?: number;
  lang?: string;
  cues: SubtitleCue[];
}

type Mode = 'both' | 'zh' | 'en' | 'off';
const MODE_KEY = 'web4d.subtitles.mode';
const MODE_LABEL: Record<Mode, string> = { both: '双语', zh: '中', en: 'EN', off: '关' };
const MODE_ORDER: Mode[] = ['both', 'zh', 'en', 'off'];

let styleInjected = false;
function injectStyle(): void {
  if (styleInjected) return;
  styleInjected = true;
  const st = document.createElement('style');
  st.textContent = `
  #web4d-subs{position:fixed;left:50%;bottom:108px;transform:translateX(-50%);z-index:2147483000;
    max-width:min(76vw,980px);padding:10px 16px 8px;border-radius:12px;
    background:rgba(8,9,13,.72);backdrop-filter:blur(8px);border:1px solid rgba(255,255,255,.10);
    color:#f5f7ff;text-align:center;line-height:1.35;pointer-events:none;
    box-shadow:0 10px 30px rgba(0,0,0,.35)}
  #web4d-subs[hidden]{display:none!important}
  #web4d-subs .zh{font-size:21px;font-weight:600;letter-spacing:.02em;text-shadow:0 2px 8px rgba(0,0,0,.7)}
  #web4d-subs .en{font-size:14.5px;color:#c8cee0;margin-top:3px;text-shadow:0 1px 6px rgba(0,0,0,.7)}
  #web4d-subs.music .zh{font-size:14px;font-weight:500;color:#dfe5f5}
  #web4d-subs-mode{position:fixed;right:132px;bottom:56px;z-index:2147483000;
    font:12px/1.4 ui-sans-serif,system-ui;color:#c9d0e4;background:rgba(18,20,28,.92);
    border:1px solid rgba(255,255,255,.14);border-radius:999px;padding:4px 11px;cursor:pointer}
  #web4d-subs-mode[hidden]{display:none!important}
  #web4d-subs-mode:hover{color:#fff;border-color:rgba(255,255,255,.35)}
  @media (max-width:640px){#web4d-subs-mode{right:12px;bottom:48px}
    #web4d-subs{bottom:86px;max-width:88vw;padding:8px 12px 6px}
    #web4d-subs .zh{font-size:17px}#web4d-subs .en{font-size:12.5px}}
  `;
  document.head.appendChild(st);
}

export class SubtitleOverlay {
  private root: HTMLDivElement;
  private zh: HTMLDivElement;
  private en: HTMLDivElement;
  private btn: HTMLButtonElement;
  private cues: SubtitleCue[] = [];
  private mode: Mode;
  private active = -2;
  private raf = 0;
  private disposed = false;

  constructor(private url: string, private getTime: () => number | null) {
    injectStyle();
    let saved = '';
    try { saved = localStorage.getItem(MODE_KEY) || ''; } catch { /* 沙箱 iframe 禁用存储 */ }
    this.mode = (saved as Mode) || 'both';
    if (!MODE_ORDER.includes(this.mode)) this.mode = 'both';

    this.root = document.createElement('div');
    this.root.id = 'web4d-subs';
    this.root.hidden = true;
    this.root.setAttribute('aria-live', 'polite');
    this.zh = document.createElement('div');
    this.zh.className = 'zh';
    this.en = document.createElement('div');
    this.en.className = 'en';
    this.btn = document.createElement('button');
    this.btn.id = 'web4d-subs-mode';
    this.btn.hidden = true;
    this.btn.type = 'button';
    this.btn.title = '字幕：双语 / 中文 / English / 关闭';
    this.btn.textContent = MODE_LABEL[this.mode];
    this.btn.onclick = (e) => {
      e.stopPropagation();
      this.mode = MODE_ORDER[(MODE_ORDER.indexOf(this.mode) + 1) % MODE_ORDER.length];
      try { localStorage.setItem(MODE_KEY, this.mode); } catch { /* ignore */ }
      this.btn.textContent = MODE_LABEL[this.mode];
      this.active = -2;
      this.render();
    };
    this.root.append(this.zh, this.en);
    document.body.appendChild(this.root);
    document.body.appendChild(this.btn);
    this.loop();
  }

  async load(): Promise<void> {
    try {
      const res = await fetch(this.url, { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as SubsFile;
      this.cues = (data.cues || []).filter((c) => Number.isFinite(c.start) && Number.isFinite(c.end)).sort((a, b) => a.start - b.start);
      this.btn.hidden = this.cues.length === 0;
    } catch {
      /* 字幕缺失不应影响播放 */
    }
  }

  private find(t: number): number {
    let lo = 0, hi = this.cues.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this.cues[mid].start <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    if (ans < 0) return -1;
    const c = this.cues[ans];
    return t <= c.end + 0.02 ? ans : -1;
  }

  private render(): void {
    const t = this.getTime();
    const idx = t == null ? -1 : this.find(t);
    if (idx === this.active) return;
    this.active = idx;
    if (this.mode === 'off' || idx < 0) { this.root.hidden = true; return; }
    const c = this.cues[idx];
    this.root.hidden = false;
    this.root.classList.toggle('music', !!c.music);
    this.zh.textContent = c.music ? '♪ 音乐（无对白）' : (this.mode === 'en' ? '' : c.zh || '');
    this.en.textContent = c.music ? '♪ Music (no dialogue)' : (this.mode === 'zh' ? '' : c.en || '');
    this.zh.style.display = this.zh.textContent ? '' : 'none';
    this.en.style.display = this.en.textContent ? '' : 'none';
  }

  private loop = (): void => {
    if (this.disposed) return;
    this.render();
    this.raf = requestAnimationFrame(this.loop);
  };

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.root.remove();
    this.btn.remove();
  }
}
