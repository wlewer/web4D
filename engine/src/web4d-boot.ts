/**
 * web4D · 4DGS 播放器启动脚本
 *
 * 职责：等 Visionary App 初始化 → 加载 4DGS 资产 → 拉远相机 →
 *      把「时间轴」和「视角」两个轴暴露成中文 UI。
 * 不修改 vendor 源码；device 共享 shim 在 index.html 的 <head> 中注入。
 *
 * 资产有两种来源（v0.9.7）：
 *   - **内置**：`?model=wedding4d`，走下面的 ASSETS 表（自带的演示资产）
 *   - **宿主注入**：`?asset=<url>&motion=<url>&duration=<秒>`，任意第三方系统的资产
 *     第二种是「插件化」的关键：宿主不需要改我们的源码，也不需要把资产放进我们的 public/。
 *
 * 协议：宿主 ↔ 播放器的消息格式全部在 `src/embed/protocol.ts`，本文件只实现 handlers。
 */

// 上游 Visionary 在每帧设置动画时间时 console.log 两条调试信息
// （app/managers/animation-manager.ts / utils/TimeCalculator.ts），循环播放时会刷屏，
// 且被浏览器渲染成醒目的 error 图标，容易被误认为“一直在请求数据”。
// 这里做定点消音：只吞这两条前缀，其它日志原样保留；属附加式改动，不改上游源码。
(() => {
  const pats = [/Set animation time to /, /TimeCalculator\] Time set to/];
  (['log', 'info', 'warn', 'error', 'debug'] as const).forEach((level) => {
    const orig = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      const s = typeof args[0] === 'string' ? (args[0] as string) : '';
      if (pats.some((p) => p.test(s))) return;
      orig(...args);
    };
  });
})();

import { createBridge, type Bridge } from './embed/bridge';
import {
  BRAND_ID,
  PROTOCOL_VERSION,
  clampView,
  normalizeTime,
  type AssetInfo,
  type Capabilities,
  type ErrorCode,
  type RotationPreset,
} from './embed/protocol';
import { FourDgsLoader } from './io/four_dgs_loader';

/**
 * 播放器构建版本，上报给宿主做能力报表。
 * 唯一真源 = package.json 的 version（v0.9.27 起现读，不再手写第二份）——
 * 与 /web4d-manifest.json 的 engineVersion 同源，宿主两侧读到的版本恒一致。
 * 更迭版本只改 package.json + 台账。
 */
import pkg from '../package.json';
const VIEWER_BUILD: string = pkg.version;

/**
 * 部署 base 感知：dev 与 5180 单入口下 BASE_URL='/'，行为与旧写死 '/models/...' 完全一致；
 * 形态 B（静态托管进宿主子路径，如 web3D 的 /app/web4d/）时 `vite build --base=/app/web4d/`
 * 会把 BASE_URL 设为该前缀，模型 URL 自动跟随，无需再改源码。
 * 写死 '/models/...' 在子路径部署下会 404 到宿主 SPA fallback 拿到 HTML。
 */
const BASE_URL: string = (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/';
const assetUrl = (p: string): string =>
  p.startsWith('/') ? BASE_URL.replace(/\/+$/, '') + p : p;
// 分段流式的时间轴纯函数（边界/回绕/浮点误差有 verify/check_sequence_timeline.mjs 单测）
import { segmentIndexAt, prefetchAt, localTimeAt, nextIndex, type SeqSeg } from './sequence/timeline';
import { f32_to_f16 } from './utils/half';
import { SubtitleOverlay } from './ui/subtitles';

// 两套可切换资产：程序化合成（验证用）/ 4DV 真实重建资产（解码后转码）
// duration：该资产真实时间轴秒数（对齐原厂 settings.json 的 animTracks.duration）。
// 时间轴按 duration 走，否则 34s 的火箭被 4s 循环压成 8.5 倍速，看起来"只有一秒"。
const ASSETS: Record<string, {
  url: string; name: string; count: string; source: string;
  duration: number; autoOrbit: boolean;
  /** 高阶球谐构建校验（构建时写入，界面明确标注；实时阶数以张量通道数为准） */
  sh?: string;
  /**
   * 原厂取景机位（已按归一化 center/scale 映射到引擎坐标，并对 Y 做与 FIX=auto
   * 同向的翻转）。唯一真源 = 各案例 settings.json 的 camera.position/target。
   * 缺省用 DEFAULT_CAMERA。
   */
  cam?: [number, number, number];
  /** 原生 4D：配套 motion.bin。有它即走 GPU compute 求值，ONNX 只推理一次取静态基准 */
  motion?: string;
  /** 官方原声（4DV demo 自带 wav）。引擎按时间轴同步 seek/播放/暂停 */
  audio?: string;
  /** 双语字幕（离线预生成 JSON，与音频时钟对齐） */
  subs?: string;
  /** 分段流式清单（全片播放） */
  seq?: string;
  /** 单段窗口秒数：seq 清单不可用时回退到该窗口循环（绝不能按全片时长播单段） */
  windowDur?: number;
}> = {
  proc: {
    url: assetUrl('/models/4DGS/masters/web4d-4dgs.onnx'),
    name: 'web4d-4dgs.onnx',
    count: '24,000 个时空高斯基元',
    source: 'Visionary (Apache-2.0) · 程序化合成',
    duration: 8, autoOrbit: true,
  },
  real: {
    url: assetUrl('/models/4DGS/masters/real4dgs-wedding.onnx'),
    name: 'real4dgs-wedding.onnx',
    count: '120,000 个真实高斯基元（主体聚焦采样）',
    // 真运动资产：物体本身在动，再叠加相机环绕＝双重运动，肉眼就是「飘逸」。
    // autoOrbit 只留给「静态场景 + 官方相机环绕」资产（rocket），见下方注释。
    source: '4DV .c.ply 解码转码 · σ² 下界钳制 2.0 · 仅本机验证',
    duration: 11, autoOrbit: false,
  },
  strict: {
    url: assetUrl('/models/4DGS/masters/real4dgs-wedding-strict.onnx'),
    name: 'real4dgs-wedding-strict.onnx',
    count: '120,000 个真实高斯基元（原厂时间窗）',
    source: '4DV .c.ply 解码转码 · 严格 σT² 时间窗 · 仅本机验证',
    duration: 11, autoOrbit: false,
  },
  hq: {
    url: assetUrl('/models/4DGS/sequences/wedding/00.onnx'),
    motion: assetUrl('/models/4DGS/sequences/wedding/00.motion.bin'),
    seq: assetUrl('/models/4DGS/sequences/wedding.json'),
    name: 'real4dgs-wedding-hq.onnx',
    count: '800,000 个真实高斯基元（2 段流式 · 全片 8s）',
    source: '4DV .c.ply 解码 · 单段窗口裁剪 + GPU 时间门控 · 仅本机验证',
    sh: 'deg2 · 8 系数 · 非零 100% · WASM 真值校准 21/24 通道',
    cam: [0.021, -0.145, 2.155],
    audio: '/dv/4dgs/demo/wedding/wedding.wav',
    subs: '/subtitles/4dv-wedding.zh-en.json',
    duration: 8, windowDur: 5, autoOrbit: false,
  },
  // 全量档：不做 80 万降采样，直接 169 万点（源 178.9 万经 p1..p99 裁剪）。
  // 对齐官方高清档密度，用于画质 A/B；显存/带宽开销约为 hq 的 2.1 倍。
  hqfull: {
    url: assetUrl('/models/4DGS/masters/real4dgs-wedding-hq-full.onnx'),
    name: 'real4dgs-wedding-hq-full.onnx',
    count: '1,690,832 个真实高斯基元（全量·未降采样）',
    source: '4DV .c.ply 高清档全量转码 · p1..p99 裁剪 · 仅本机验证',
    sh: 'deg2 · 8 系数 · 非零 100% · WASM 真值校准 21/24 通道',
    cam: [0.021, -0.145, 2.155],
    audio: '/dv/4dgs/demo/wedding/wedding.wav',
    subs: '/subtitles/4dv-wedding.zh-en.json',
    duration: 11, autoOrbit: false,
  },
  rocket: {
    url: assetUrl('/models/4DGS/masters/real4dgs-rocket-hq.onnx'),
    name: 'real4dgs-rocket-hq.onnx',
    // 高清 sh3 源 694,813 点聚合后 425,960 点可用；诚实写实际数，不沿用旧 80 万虚报。
    count: '425,960 个真实高斯基元（高清 sh3·7 段聚合·官方 34s 相机动画）',
    source: '4DV .c.ply 解码转码 · 原厂取景 center(0,40,0)/视野 112 单位 · 仅本机验证',
    cam: [0, 0, 2.143],
    audio: '/dv/4dgs/demo/rocket/rocket_35s_audio.wav',
    subs: '/subtitles/4dv-rocket.zh-en.json',
    // 唯一需要 autoOrbit 的内置资产：--zero-motion，原始就是「静态塔 + 相机环绕」，
    // 环绕是资产内容本身，不是叠加的装饰运动。
    duration: 34, autoOrbit: true,
  },
  // 4DV 高清档新增的两个真实案例（cat 50s / timtalk 45.7s），从 200w+sh2 高清源转 80 万点 ONNX。
  // 走自研引擎，不依赖原厂播放器（单入口 /dv 路径下原厂 JS 的 contentName 推导会失配）。
  cat: {
    // 单段窗口资产：cat 全片 10 段×5s，这里只含第 1 段（μT 已裁到 0..5s、σT≤2s），
    // 运动学走 motion.bin（GPU 求值）。此前把本段按 56.5s 播 → 尾部点消失/拖影。
    url: assetUrl('/models/4DGS/sequences/cat/00.onnx'),
    motion: assetUrl('/models/4DGS/sequences/cat/00.motion.bin'),
    seq: assetUrl('/models/4DGS/sequences/cat.json'),
    name: 'real4dgs-cat-hq.onnx',
    count: '800,000 个真实高斯基元（10 段流式 · 全片 50s）',
    source: '4DV .c.ply 高清 200w+sh2 解码 · 单段窗口裁剪 + GPU 时间门控 · 仅本机验证',
    sh: 'deg2 · 8 系数 · 非零 100% · WASM 真值校准 21/24 通道',
    cam: [-0.205, -1.606, 5.253],
    duration: 50, windowDur: 5, autoOrbit: false,
  },
  catmq: {
    // MQ 交付档（P0-2）：200k 点/段重建，单段约 30MB；与 HQ 共用相机与归一化口径。
    // 清单仍是 v1（cat.mq.json），段落 cat/mq/，引擎侧零协议改动。
    url: assetUrl('/models/4DGS/sequences/cat/mq/00.onnx'),
    motion: assetUrl('/models/4DGS/sequences/cat/mq/00.motion.bin'),
    seq: assetUrl('/models/4DGS/sequences/cat.mq.json'),
    name: 'real4dgs-cat-mq.onnx',
    count: '194,437 个真实高斯基元（MQ · 10 段流式 · 全片 50s）',
    source: '4DV .c.ply 200w 源 → 200k 点/段 · 单段约 30MB · 公网档',
    sh: 'deg2 · 8 系数 · 非零 100%',
    cam: [-0.205, -1.606, 5.253],
    duration: 50, windowDur: 5, autoOrbit: false,
  },
  timtalkmq: {
    // MQ 交付档（P0-2）：timtalk 200k/段；保留原声与双语字幕。
    url: assetUrl('/models/4DGS/sequences/timtalk/mq/00.onnx'),
    motion: assetUrl('/models/4DGS/sequences/timtalk/mq/00.motion.bin'),
    seq: assetUrl('/models/4DGS/sequences/timtalk.mq.json'),
    name: 'real4dgs-timtalk-mq.onnx',
    count: '192,225 个真实高斯基元（MQ · 10 段流式 · 全片 45.7s）',
    source: '4DV .c.ply 200w 源 → 200k 点/段 · 单段约 30MB · 公网档',
    sh: 'deg2 · 8 系数 · 非零 100%',
    audio: '/dv/4dgs/demo/tim_talking/tim_talking_audio.wav',
    subs: '/subtitles/4dv-timtalk.zh-en.json',
    duration: 45.7, windowDur: 5, autoOrbit: false,
  },
  timtalk: {
    // 同 cat：全片 10 段（末段 0.7s），本资产只含第 1 段窗口（5s）。
    url: assetUrl('/models/4DGS/sequences/timtalk/00.onnx'),
    motion: assetUrl('/models/4DGS/sequences/timtalk/00.motion.bin'),
    seq: assetUrl('/models/4DGS/sequences/timtalk.json'),
    name: 'real4dgs-timtalk-hq.onnx',
    count: '800,000 个真实高斯基元（10 段流式 · 全片 45.7s）',
    source: '4DV .c.ply 高清 200w+sh2 解码 · 单段窗口裁剪 + GPU 时间门控 · 仅本机验证',
    sh: 'deg2 · 8 系数 · 非零 100% · WASM 真值校准 21/24 通道',
    audio: '/dv/4dgs/demo/tim_talking/tim_talking_audio.wav',
    subs: '/subtitles/4dv-timtalk.zh-en.json',
    duration: 45.7, windowDur: 5, autoOrbit: false,
  },
  // 新补案例：new_jazz（30s，高清 200w+sh2）。补下→解码→转码全链路走通。
  newjazzmq: {
    url: assetUrl('/models/4DGS/sequences/newjazz/mq/00.onnx'),
    motion: assetUrl('/models/4DGS/sequences/newjazz/mq/00.motion.bin'),
    seq: assetUrl('/models/4DGS/sequences/newjazz.mq.json'),
    name: 'real4dgs-newjazz-mq.onnx',
    count: '187,635 个真实高斯基元（MQ · 6 段流式 · 全片 30s）',
    source: '4DV .c.ply 200w 源 → 200k 点/段 · 单段约 30MB · 公网档',
    sh: 'deg2 · 8 系数 · 非零 100%',
    cam: [-0.149, -0.132, 1.907],
    audio: '/dv/4dgs/demo/new_jazz/new_jazz_audio.wav',
    subs: '/subtitles/4dv-newjazz.zh-en.json',
    duration: 30, windowDur: 5, autoOrbit: false,
  },
  newjazz: {
    url: assetUrl('/models/4DGS/sequences/newjazz/00.onnx'),
    motion: assetUrl('/models/4DGS/sequences/newjazz/00.motion.bin'),
    seq: assetUrl('/models/4DGS/sequences/newjazz.json'),
    name: 'real4dgs-newjazz-hq.onnx',
    count: '800,000 个真实高斯基元（6 段流式 · 全片 30s）',
    source: '4DV .c.ply 高清 200w+sh2 解码 · 单段窗口裁剪 + GPU 时间门控 · 仅本机验证',
    sh: 'deg2 · 8 系数 · 非零 100% · WASM 真值校准 21/24 通道',
    cam: [-0.149, -0.132, 1.907],
    audio: '/dv/4dgs/demo/new_jazz/new_jazz_audio.wav',
    subs: '/subtitles/4dv-newjazz.zh-en.json',
    duration: 30, windowDur: 5, autoOrbit: false,
  },
  // ---- 原生 4D（GPU compute 求值，不逐帧推理）----
  wedding4d: {
    url: assetUrl('/models/4DGS/masters/native4d-wedding.onnx'),
    motion: assetUrl('/models/4DGS/masters/native4d-wedding.motion.bin'),
    name: 'native4d-wedding',
    count: '400,000 个高斯基元 · 原生 4D 求值',
    source: '4DV .c.ply → pos0 静态基准 + motion.bin 运动学；pos(t)/门控由 compute shader 求值',
    duration: 11, autoOrbit: false,
  },
  // ---- 自有 .4dgs 容器（静态高斯 + 运动学单文件，v0.9.28 接线）----
  c4d: {
    url: assetUrl('/models/4DGS/container/native4d-wedding.4dgs'),
    name: 'native4d-wedding.4dgs',
    count: '400,000 个高斯基元 · 自有容器单文件',
    source: '4DV .c.ply → tools/4dgs 导出 .4dgs（POS0+COV6+OPAC+SH0C+MOTN/MUT0/SGMT）· 仅本机验证',
    duration: 11, autoOrbit: false,
  },
};
/**
 * 解析本次要加载的资产。
 *
 * 优先级：`?asset=`（宿主注入）> `?model=`（内置演示）> 默认程序化资产。
 *
 * 宿主注入模式下 `duration` 必须由宿主管；缺省按 8s 处理并 warn ——
 * 因为时间轴的秒数换算（`t * duration`）一旦错了，整个 4D 效果会整体快/慢，
 * 而画面上看不出来「是时间轴错了」还是「资产本来就长这样」。
 */
interface ResolvedAsset {
  key: string;
  url: string;
  motion?: string;
  name: string;
  count: string;
  source: string;
  duration: number;
  autoOrbit: boolean;
  sh?: string;
  cam?: [number, number, number];
  audio?: string;
  subs?: string;
  /** 分段流式清单：存在时按窗口预取/换段，播完整片（首段仍由 url/motion 直接加载） */
  seq?: string;
  /** 单段窗口秒数：seq 清单不可用时回退到该窗口循环（绝不能按全片时长播单段） */
  windowDur?: number;
}

/** 宿主注入资产按 name 推导字幕：dance_color → /subtitles/4dv-dancecolor.zh-en.json */
function deriveSubs(name: string | null): string | undefined {
  const norm = (name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return norm ? `/subtitles/4dv-${norm}.zh-en.json` : undefined;
}

function resolveAsset(): ResolvedAsset {
  const q = new URLSearchParams(location.search);
  const injected = q.get('asset');
  if (injected) {
    const durRaw = Number(q.get('duration'));
    const duration = Number.isFinite(durRaw) && durRaw > 0 ? durRaw : 8;
    if (!(Number.isFinite(durRaw) && durRaw > 0)) {
      console.warn('[web4D] ?asset= 模式缺少合法 duration，按 8s 处理；时间轴秒数会不准');
    }
    const motion = q.get('motion') || undefined;
    let host = '自定义来源';
    try {
      host = new URL(injected, location.href).host || host;
    } catch {
      /* 相对路径也能用，host 保持默认 */
    }
    const camRaw = q.get('cam');
    const cam = camRaw
      ? (camRaw.split(',').map(Number) as [number, number, number])
      : undefined;
    return {
      key: 'host',
      url: injected,
      motion,
      name: q.get('name') || injected.split('/').pop() || 'asset',
      count: q.get('count')
        || (motion ? '宿主注入资产 · 原生 4D GPU 求值' : '宿主注入资产 · 静态基准'),
      source: `宿主注入 · ${host}`,
      duration,
      autoOrbit: q.get('orbit') === '0' ? false : true,
      cam,
      sh: q.get('sh') || undefined,
      audio: q.get('audio') || undefined,
      subs: q.get('subs') || deriveSubs(q.get('name')),
      seq: q.get('seq') || undefined,
      windowDur: Number(q.get('window')) > 0 ? Number(q.get('window')) : undefined,
    };
  }

  const key = q.get('model') || 'proc';
  // 拼写别名：官方案例名是 timtalk（无 e），文档/宿主偶尔写成 timetalk。
  // 不做别名时 ASSETS[key] 查不到会静默回退 proc —— 表现为「选了真模型却在放合成资产」。
  const alias: Record<string, string> = { timetalk: 'timtalk' };
  const resolvedKey = alias[key] ?? key;
  const known = Object.prototype.hasOwnProperty.call(ASSETS, resolvedKey);
  if (!known && key !== 'proc') {
    console.warn(`[web4D] 未知 model=${key}，已回退 proc；可用：${Object.keys(ASSETS).join(',')}`);
  }
  const hit = known ? ASSETS[resolvedKey] : ASSETS.proc;
  // `?orbit=0/1` 对内置资产同样生效（此前只在 ?asset= 宿主注入模式支持）。
  // 用户抱怨「镜头老自己转」时，这是不改代码的兜底开关；不传则按资产语义。
  const orbitParam = q.get('orbit');
  const autoOrbit = orbitParam === '0' ? false
    : orbitParam === '1' ? true
    : hit.autoOrbit;
  return { ...hit, key: known ? resolvedKey : 'proc', autoOrbit };
}

const ASSET = resolveAsset();
const assetKey = ASSET.key;
const MODEL_URL = ASSET.url;

// ---- 官方原声：与时间轴同步（seek/播放/暂停/倍速）----
// 引擎本身只做视觉；4DV 素材自带 wav。这里把 wav 挂到同一条时间轴：
//   t∈[0,1) → audio.currentTime = t × audio.duration（未知时用资产时长）
// 自动播放被浏览器拦截时，右下角出现「开启原声」按钮（embed 下也可见），点击后恢复同步。
const MUTED = new URLSearchParams(location.search).get('mute') === '1';
const AUDIO_URL = MUTED ? '' : (ASSET.audio || '');
const audioEl = AUDIO_URL ? new Audio(AUDIO_URL) : null;
if (audioEl) { audioEl.loop = true; audioEl.preload = 'auto'; }
// 自证/探针句柄：音频状态可被宿主与验证脚本读取（不是 UI 假标签）
(globalThis as { __web4dAudio?: HTMLAudioElement | null }).__web4dAudio = audioEl;
// 双语字幕：优先 ?subs=，否则用资产登记的离线字幕；只有真的挂到音频才显示，避免画面/字幕错轴。
const SUBS_URL = (new URLSearchParams(location.search).get('subs') || ASSET.subs || '').trim();
const subtitleOverlay = SUBS_URL && audioEl
  ? new SubtitleOverlay(SUBS_URL, () => (Number.isFinite(audioEl.currentTime) ? audioEl.currentTime : null))
  : null;
void subtitleOverlay?.load();
let soundBtn: HTMLButtonElement | null = null;
function audioTarget(): number {
  // 时间轴以「播放器时长」为准：分段资产只播本段（如 5s），音频若按整条 wav
  // 的 45.7s 映射，5s 画面会配到 45.7s 的音轨片段上（9 倍速错位）。
  const audioDur = audioEl && Number.isFinite(audioEl.duration) && audioEl.duration > 0
    ? audioEl.duration
    : 0;
  const dur = cycleSeconds > 0 ? cycleSeconds : (audioDur || 4);
  return (t * dur) % Math.max(dur, 0.1);
}
function syncAudio(force = false): void {
  if (!audioEl) return;
  const target = audioTarget();
  if (force || Math.abs(audioEl.currentTime - target) > 0.35) {
    try { audioEl.currentTime = target; } catch { /* metadata 未就绪时忽略 */ }
  }
}
function showSoundButton(): void {
  if (soundBtn || !audioEl) return;
  const b = document.createElement('button');
  b.textContent = '🔊 开启原声';
  b.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:9999;padding:8px 12px;' +
    'border-radius:8px;border:1px solid #2a3b4d;background:rgba(10,14,20,.88);color:#cfe3ff;' +
    'font:12px system-ui;cursor:pointer';
  b.addEventListener('click', () => {
    if (!audioEl) return;
    audioEl.play().then(() => { b.remove(); soundBtn = null; syncAudio(true); }).catch(() => {});
  });
  document.body.appendChild(b);
  soundBtn = b;
}
function audioPlay(): void {
  if (!audioEl) return;
  syncAudio(true);
  audioEl.playbackRate = Number((document.getElementById('speedSelect') as HTMLSelectElement | null)?.value) || 1;
  audioEl.play().then(() => { soundBtn?.remove(); soundBtn = null; }).catch(() => showSoundButton());
}
function audioPause(): void { audioEl?.pause(); }
const DEFAULT_CAMERA: [number, number, number] = [0, 1.2, 4.2];


// ---- 坐标校正（倒立真因） -------------------------------------------------
// 现象：同一份 ONNX，离线针孔投影（Y-up）渲出来正立（verify/rocket-engine-cam.png），
// 引擎却渲成上下颠倒（地面在上、塔架朝下）。用 diag(1,-1,-1) 重渲一张
// （verify/rocket-model-opencv.png）与现场截图逐像素吻合 → 确认引擎多转了 180°。
//
// 根因：vendors/Visionary/src/app/GaussianModel.ts:179-188
//   const opencvCorrection = new Matrix4().makeScale(1, -1, -1);
//   opencvCorrection.premultiply(matrix);   // 最终 model = diag(1,-1,-1) × TRS
// 这层是给「OpenCV 系（Y 向下 / Z 向前）」资产做的修正；我们的 ONNX 来自 4DV 的
// Y-up 世界系（settings.json 相机 position[0,40,120] → target[0,40,0] 同高平视），
// 于是被多转 180°。
//
// 两条渲染路径都要覆盖：
//  A) GaussianModel 路径（three 集成）：transform = D × compose(TRS)，D=diag(1,-1,-1)。
//     要得到目标矩阵 W 需令 TRS 合成 D·W；每帧 syncTransformToGPU() 会用 TRS 重算，
//     所以只能改 rotation，改 transform 会被覆盖。
//  B) 低层 PointCloud 路径：直接 setModelTransform(W)，渲染器只读不改，持久有效。
//
// ?fix= 可现场对比：auto（默认，绕 X 转 180° 摆正）| none（引擎原样·倒立）|
// flipY（上下镜像）| flipZ（左右镜像）
//
// ⚠️ v0.9.2 修正：`mat` 是**直接写进 pc.transform 的最终矩阵**，不要再乘引擎的 D。
//
// 排查结论（三条硬证据）：
//   1. `GaussianRenderer` 里没有 `getGaussianModels`（grep 计数 = 0）→ 旧代码 A 分支恒空；
//   2. ONNX 不经过 `gaussian-loader` → 从不创建 GaussianModel → 引擎的
//      `diag(1,-1,-1)`（GaussianModel.ts:179-188）**在 ONNX 路径上根本不参与**；
//   3. `pc.transform` 初值是 identity（point_cloud.ts:59-64）。
// 于是旧 `auto.mat = identity` 等于「把 identity 再写一遍」—— 日志打"已应用"，
// 画面纹丝不动。这就是火箭/婚礼一直倒立的真正原因。
//
// 既然 ONNX 用 identity 时画面是倒的（用户实测），说明引擎投影比标准针孔投影
// 多翻了一次 Y（离线 render_onnx_preview.py 用标准 Y-up 渲同一份 ONNX 是正立的）。
// 抵消一次 Y 翻转的正确矩阵是 diag(1,-1,1)：纯上下镜像，人物仍正面朝向相机。
// （diag(1,-1,-1) 也能让画面正立，但它同时翻了 Z，等于从背面看 —— 留作备选预设。）
const FIX_TABLE: Record<string, { euler: [number, number, number]; mat: number[] }> = {
  // 摆正：上下镜像（抵消引擎多翻的一次 Y）
  auto: {
    euler: [Math.PI, 0, 0],
    mat: [1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
  },
  // 引擎原样（identity），留作对照 —— 画面会是倒的
  none: {
    euler: [0, 0, 0],
    mat: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
  },
  // 纯上下镜像（与 auto 相同，保留旧名字）
  flipY: {
    euler: [0, 0, Math.PI],
    mat: [1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
  },
  // 纯左右镜像
  flipZ: {
    euler: [0, Math.PI, 0],
    mat: [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
  },
  // 绕 X 180°：画面正立但前后翻转（从背面看），用于确认"是不是纯镜像"
  rotx180: {
    euler: [Math.PI, 0, 0],
    mat: [1, 0, 0, 0, 0, -1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1],
  },
};
const FIX_KEY = new URLSearchParams(location.search).get('fix') || 'auto';
const FIX = FIX_TABLE[FIX_KEY] ?? FIX_TABLE.auto;

// ---- 初始姿态（提交页/宿主持久化）：rot=角度, pos=世界位移, scale=整体缩放 ----
// 与 FIX 坐标校正叠加：POSE = T · Rx · Ry · Rz · S · FIX。
// 提交页用 rot 做“3D 旋转纠正”，确认上墙后写进资产索引。
function _triple(name: string, def: [number, number, number]): [number, number, number] {
  const raw = new URLSearchParams(location.search).get(name);
  if (!raw) return def;
  const v = raw.split(',').map(Number);
  return v.length === 3 && v.every(Number.isFinite) ? [v[0], v[1], v[2]] : def;
}
const POSE_ROT = _triple('rot', [0, 0, 0]);
const POSE_POS = _triple('pos', [0, 0, 0]);
const POSE_SCALE = (() => {
  const v = Number(new URLSearchParams(location.search).get('scale'));
  return Number.isFinite(v) && v > 0.05 && v < 20 ? v : 1;
})();
function matTrans(x: number, y: number, z: number): Float32Array {
  return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);
}
function matScale(s: number): Float32Array {
  return new Float32Array([s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, 0, 0, 0, 1]);
}
function buildPose(base: number[]): Float32Array<ArrayBufferLike> {
  const rad = (d: number) => (d * Math.PI) / 180;
  let m: Float32Array<ArrayBufferLike> = Float32Array.from(base);
  m = mul4(matTrans(POSE_POS[0], POSE_POS[1], POSE_POS[2]), m);
  m = mul4(axisRotation('x', rad(POSE_ROT[0])), m);
  m = mul4(axisRotation('y', rad(POSE_ROT[1])), m);
  m = mul4(axisRotation('z', rad(POSE_ROT[2])), m);
  m = mul4(matScale(POSE_SCALE), m);
  return m;
}
const POSE_MAT = buildPose(FIX.mat);


// ---- 模型变换：坐标校正 + 手动旋转（同一套机制）----------------------------
// 关键教训（v0.9.2）：不要用 `app.getModels()` 拿模型 —— 它返回 ModelInfo，
// model-manager.ts:57-68 显式 map 掉了 pointCloud；必须用 getFullModels()。
// 更稳的是直接持有 pointCloud 引用本身：`preprocessor.dispatchModel()` 每帧都会
// `pc.updateModelParamsWithOffset(pc.transform, baseOffset)`，所以只要写进
// `pc.transform` 就一定生效，不存在"被覆盖"的问题（被覆盖的只有 GaussianModel 的
// transform 字段 —— 它每帧由 TRS 重算，所以那条路径只能改 rotation）。

/** 列主序 4×4 乘法：C = A·B（先应用 B，再应用 A） */
function mul4(a: ArrayLike<number>, b: ArrayLike<number>): Float32Array {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
      o[c * 4 + r] = s;
    }
  }
  return o;
}

/** 绕世界坐标轴的旋转矩阵（列主序，与 WGSL mat4x4<f32> 一致） */
function axisRotation(axis: 'x' | 'y' | 'z', rad: number): Float32Array {
  const c = Math.cos(rad), s = Math.sin(rad);
  if (axis === 'x') return new Float32Array([1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]);
  if (axis === 'y') return new Float32Array([c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]);
  return new Float32Array([c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
}

/** 所有已注册模型的 pointCloud（去重；这就是渲染器每帧真正在读的那些对象） */
function allPointClouds(): any[] {
  const entries: any[] = (app as any)?.getFullModels?.() ?? [];
  const out: any[] = [];
  for (const m of entries) {
    const pc = m?.pointCloud;
    if (pc?.setTransform && !out.includes(pc)) out.push(pc);
  }
  return out;
}

function allGaussianModels(): any[] {
  return (app as any)?.renderer?.getGaussianModels?.() ?? [];
}

/** 把模型变换整体替换为某个预设矩阵（比连点 ±90° 更快命中正确朝向） */
const ROT_PRESETS: Record<string, { mat: number[]; label: string }> = {
  base: { mat: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], label: '原样 0°' },
  x180: { mat: [1, 0, 0, 0, 0, -1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1], label: 'X 180°' },
  y180: { mat: [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1], label: 'Y 180°' },
  z180: { mat: [-1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], label: 'Z 180°' },
};

function setRotPreset(key: string): boolean {
  const p = ROT_PRESETS[key];
  if (!p) return false;
  const pcs = allPointClouds();
  if (!pcs.length) {
    console.warn('[web4D] 预设失败：还没有已注册的模型');
    return false;
  }
  for (const pc of pcs) pc.setTransform(Float32Array.from(p.mat));
  // GaussianModel 路径：euler 语义是 TRS 旋转（最终还会乘引擎 D），
  // 因此这里的 180° 预设统一按「绕该轴 π」下发，现场以看到的画面为准微调。
  for (const gm of allGaussianModels()) {
    if (!gm?.rotation) continue;
    const a = key === 'x180' ? Math.PI : 0;
    const b = key === 'y180' ? Math.PI : 0;
    const c = key === 'z180' ? Math.PI : 0;
    gm.rotation.set(a, b, c);
    gm.updateMatrix?.();
    gm.syncTransformToGPU?.(0);
  }
  rotDeg = { x: 0, y: 0, z: 0 };
  updateRotLine();
  console.log(`[web4D] 朝向预设 → ${p.label}`);
  return true;
}

/**
 * 打印所有点云当前的实际变换矩阵。
 * 这是"倒立排查"的关键证据：渲染器每帧就用 pc.transform 做 model 矩阵，
 * 打印出来的值就是 GPU 真正在用的值，不是我们以为写进去的值。
 */
function dumpTransforms(): void {
  const pcs = allPointClouds();
  if (!pcs.length) {
    console.warn('[web4D] dumpTransforms：还没有点云');
    return;
  }
  pcs.forEach((pc, i) => {
    const m = Array.from(pc.transform as Float32Array).map((v) => (Math.abs(v) < 1e-6 ? 0 : v));
    console.log(
      `[web4D] 点云#${i} ${pc.numPoints} 点 transform = ` +
      `[[${m.slice(0, 4).join(',')}],[${m.slice(4, 8).join(',')}],[${m.slice(8, 12).join(',')}],[${m.slice(12, 16).join(',')}]]`
    );
  });
}



/** 手动旋转累计角度（仅用于界面显示；预设切换会归零） */
let rotDeg = { x: 0, y: 0, z: 0 };

function updateRotLine() {
  const line = document.getElementById('rotLine');
  if (line) {
    line.textContent = `当前朝向 X ${rotDeg.x}° · Y ${rotDeg.y}° · Z ${rotDeg.z}°`;
  }
}

/**
 * 把模型绕某个世界轴旋转指定角度（正负 90° 最常用）。
 * 左乘旋转矩阵 = 绕世界轴转，与用户"在屏幕上把它翻过来"的直觉一致。
 */
function rotateModel(axis: 'x' | 'y' | 'z', deg: number): boolean {
  const pcs = allPointClouds();
  const gmodels = allGaussianModels();
  if (!pcs.length && !gmodels.length) {
    console.warn('[web4D] 旋转失败：还没有已注册的模型');
    return false;
  }
  const rad = (deg * Math.PI) / 180;

  for (const pc of pcs) {
    const cur = Float32Array.from(pc.transform as Float32Array);
    pc.setTransform(mul4(axisRotation(axis, rad), cur));
  }
  for (const gm of gmodels) {
    if (!gm?.rotation) continue;
    const r = gm.rotation;
    r.set(r.x + (axis === 'x' ? rad : 0), r.y + (axis === 'y' ? rad : 0), r.z + (axis === 'z' ? rad : 0));
    gm.updateMatrix?.();
    gm.syncTransformToGPU?.(0);
  }

  rotDeg[axis] += deg;
  updateRotLine();
  console.log(
    `[web4D] 旋转 ${axis.toUpperCase()} ${deg > 0 ? '+' : ''}${deg}° → ` +
    `累计 X${rotDeg.x}° Y${rotDeg.y}° Z${rotDeg.z}°（作用于 ${pcs.length} 个点云 / ${gmodels.length} 个 GaussianModel）`
  );
  return true;
}

/** 复位到该资产的标准朝向（即 ?fix= 指定的校正结果） */
function resetModelRotation(): void {
  const pcs = allPointClouds();
  for (const pc of pcs) pc.setTransform(Float32Array.from(POSE_MAT));
  for (const gm of allGaussianModels()) {
    if (!gm?.rotation) continue;
    gm.rotation.set(FIX.euler[0], FIX.euler[1], FIX.euler[2]);
    gm.updateMatrix?.();
    gm.syncTransformToGPU?.(0);
  }
  rotDeg = { x: 0, y: 0, z: 0 };
  updateRotLine();
  console.log(`[web4D] 朝向已复位到 fix=${FIX_KEY}`);
}

/** 自动校正是否已落地（只做一次，避免反复 retry 冲掉用户手动旋转） */
let fixApplied = false;

/** 施加坐标校正；返回是否已确认落到渲染路径上 */
function fixModel(): boolean {
  if (fixApplied) return true;
  const table = FIX;
  const pcs = allPointClouds();
  const gmodels = allGaussianModels();

  // 注意：table.mat 只是 FIX 基础校正；提交页保存的 rot/pos/scale 在 POSE_MAT 里。
  for (const pc of pcs) pc.setTransform(Float32Array.from(POSE_MAT));
  for (const gm of gmodels) {
    if (!gm?.rotation) continue;
    gm.rotation.set(table.euler[0], table.euler[1], table.euler[2]);
    gm.updateMatrix?.();
    gm.syncTransformToGPU?.(0);
  }

  // 兜底：拿不到 pointCloud 引用时退回 modelManager 的按 id 接口
  if (!pcs.length) {
    const mgr = app?.getModelManager?.();
    if (mgr?.getModels && mgr?.setModelTransform) {
      for (const m of mgr.getModels()) mgr.setModelTransform(m.id, table.mat);
    }
  }

  const total = pcs.length + gmodels.length;
  if (total > 0) {
    fixApplied = true;
    console.log(
      `[web4D] 坐标校正 fix=${FIX_KEY} 已应用 · 点云 ${pcs.length} 个 / GaussianModel ${gmodels.length} 个 · ` +
      `matrix=[${Array.from(table.mat).slice(0, 6).map((v) => v.toFixed(2)).join(',')}…]`
    );
  } else {
    console.warn('[web4D] 坐标校正：尚无已注册模型，稍后重试');
  }
  return total > 0;
}

function fixModelRetry() {
  fixModel();
  setTimeout(fixModel, 60);
  setTimeout(fixModel, 600);
  setTimeout(fixModel, 2000); // 覆盖 ONNX 推理首帧较晚建模型的情况
}

// 时间轴一圈的秒数 = 该资产真实时长（原厂 rocket 34s / wedding 8s）。
// 原来写死 4s 会把 34s 的火箭压成 8.5 倍速播放，用户体感"只有一秒"。
/**
 * 时间轴周期 = 资产真实时长。
 * 环绕另用独立周期：作品墙 iframe（selforbit）里 34s 转一圈在火箭特写下太晃，
 * 用户反馈"晃来晃去"，改为 4 倍慢速（约 136s/圈），保留动态感但不晕。
 * 宿主 Player 内嵌（非 selforbit）不受影响，视角仍由宿主驱动。
 */
const CYCLE_SECONDS = ASSET.duration || 4;
/** 实际播放周期：分段清单不可用时会回退到本段窗口，而不是拿全片时长硬播单段 */
let cycleSeconds = CYCLE_SECONDS;

// 宿主内嵌模式：宿主用 iframe 加载 `?embed=1&asset=…`，
// 由宿主提供 (view,time)；独立窗口模式（无 embed 参数）行为完全不变。
const EMBED = new URLSearchParams(location.search).get('embed') === '1';
/** 作品墙等「iframe 即完整播放器、无宿主视角控制」的场景显式开 selforbit=1，
 *  让静态场景（如 rocket 官方相机轨迹资产）在 embed 下也能环绕展示主体。
 *  默认 embed 仍由宿主 (view,time) 驱动，绝不两边抢相机。 */
const SELF_ORBIT = EMBED && new URLSearchParams(location.search).get('selforbit') === '1';
/**
 * 作品墙 iframe 无宿主下发时间：embed 默认 setPlaying(false) 会把时间锁死在 t=0，
 * 真形变资产（cat/wedding/timetalk）看起来就是一张静态图（用户 2026-11-18 截图反馈）。
 * selfplay=1 让「iframe 即完整播放器」场景自驱动时间；宿主 Player 默认行为不变。
 */
const SELF_PLAY = EMBED && new URLSearchParams(location.search).get('selfplay') === '1';
/** 作品墙环绕周期：34s 一圈在火箭特写下太晃（用户反馈），放慢 4 倍且至少 60s。
 *  宿主 Player 非 selforbit 不受影响，视角仍由宿主 (view,time) 驱动。 */
const ORBIT_SECONDS = SELF_ORBIT ? Math.max(CYCLE_SECONDS * 4, 60) : CYCLE_SECONDS;
if (EMBED) document.body.classList.add('embed');

const el = (id: string) => document.getElementById(id) as HTMLElement;
const slider = el('timeSlider') as HTMLInputElement;
const timeValue = el('timeValue');
const playBtn = el('playBtn') as HTMLButtonElement;
const speedSelect = el('speedSelect') as HTMLSelectElement;
const statusLine = el('statusLine');
const sidePanel = el('sidePanel');
const togglePanel = el('togglePanel') as HTMLButtonElement;

function setStatus(msg: string, isError = false) {
  statusLine.textContent = msg;
  statusLine.classList.toggle('error', isError);
  console.log('[web4D-4DGS]', msg);
}

async function waitForApp(timeoutMs = 45000): Promise<any> {
  const start = performance.now();
  while (performance.now() - start < timeoutMs) {
    const w = window as any;
    if (w.gaussianApp) return w.gaussianApp;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('渲染器初始化超时（WebGPU 不可用？）');
}

/**
 * 4D 门控的 σT 显示上限（秒）：原厂 `isSubSegmentActive` 会按子段区间剔除"不属于本段"的点；
 * 我们只有 μT/σT 三元组，尾部大 σT 点会在窗口外以 w≈0.3~0.8 继续显示并被 motion 拉开，
# 表现为草席/窗帘的白色雾刺（实测）。默认把 (0, 50] 秒内的 σT 收到 0.6s；
# >50s 的常显哨兵（静态背景）保持原样；?sigma=0 可关闭该策略。
 */
const SIGMA_CAP = (() => {
  const raw = new URLSearchParams(location.search).get('sigma');
  if (raw === '0') return 0;
  const v = Number(raw);
  return Number.isFinite(v) && v > 0 ? v : 0.6;
})();

function decodeF16(bits: number): number {
  const s = (bits & 0x8000) ? -1 : 1;
  const e = (bits >> 10) & 0x1f;
  const m = bits & 0x3ff;
  if (e === 0) return s * m * 2 ** -24;
  if (e === 31) return m ? NaN : s * Infinity;
  return s * (1 + m / 1024) * 2 ** (e - 15);
}

/** 就地收紧 motion.bin 的 σT（每点 3×u32：word2 低 16 位是 f16 σT） */
function clampMotionSigma(packed: Uint32Array, cap: number): { changed: number } {
  if (!(cap > 0)) return { changed: 0 };
  let changed = 0;
  const capBits = f32_to_f16(cap);
  for (let i = 0; i < packed.length; i += 3) {
    const w2 = packed[i + 2];
    const bits = w2 & 0xffff;
    if (bits === 0) continue;
    const sig = decodeF16(bits);
    if (sig > cap && sig <= 50) {
      packed[i + 2] = (w2 & 0xffff0000) | capBits;
      changed++;
    }
  }
  return { changed };
}

let app: any = null;
/** 原生 4D 的 pointCloud：有值表示时间由 GPU 求值，applyTime 直接写 uniform */
let native4dPC: any = null;
type FrameSeqState = {
  duration: number; fps: number; index: number;
  list: { t?: number; asset: string }[];
  base: URL;
  entries: (any | null)[];            // 未加载的帧为 null
  loads: Map<number, Promise<any>>;   // 正在加载的帧（去重）
  failed: Set<number>;
  target: number;                     // 时间轴当前想要的帧
};
let frameSeq: FrameSeqState | null = null;
let playing = false;
let t = 0;
let lastTs = 0;
let rafId = 0;

// ---------------------------------------------------------------------------
// 分段流式（?seq=）：官方案例全片由每段 5s 的 native4d 资产接力。
// 时间语义：每段 μT 是段内局部的；播放时写 uniform 的是 t_abs - seg.start。
// 预取：当前段走到 40% 时后台加载下一段（fetch+ORT 约 1~3s，窗口 5s 留足余量），
// 到点先隐藏旧模型再显示新模型，旧模型延迟 dispose（避免当帧仍引用其 buffer）。
// 相机不重拟合：这里直接调 onnxManager，绕开 app.loadONNXModel 的 setupCameraForFirstModel。
// ---------------------------------------------------------------------------
type SeqItem = SeqSeg & { asset: string; motion: string };
type SeqEntry = { id: string; entry: any; pc: any };
const SEQ_MAX_FAILS = 5;
const SEQ_URL = ASSET.seq || '';
/** Mode C：逐帧静态 3DGS 清单 URL */
const FRAMES_URL = new URLSearchParams(location.search).get('frames') || '';
let seq: {
  segs: SeqItem[];
  duration: number;
  idx: number;
  cur: SeqEntry | null;
  cache: Map<number, SeqEntry>;
  loading: Set<number>;
  /** 失败退避：永久 404 时不能每帧重试（会变成请求风暴） */
  fails: Map<number, { n: number; until: number }>;
  /** 最近一次段加载耗时（自证用：__web4dSeq().lastTiming） */
  lastTiming: { i: number; ms: number; prefetch: boolean } | null;
} | null = null;

function seqDevice(): GPUDevice | undefined {
  return (app as any)?.renderer?.device ?? (app as any)?.gpu?.device;
}

async function seqLoad(i: number, prefetch = false): Promise<SeqEntry | null> {
  if (!app || !seq || seq.loading.has(i) || seq.cache.has(i)) return seq?.cache.get(i) ?? null;
  seq.loading.add(i);
  const seg = seq.segs[i];
  const t0 = performance.now();
  let created: any = null;
  try {
    const dev = seqDevice();
    const cm = app.getCameraManager?.();
    const onnxMgr = (app as any).getONNXManager?.() ?? (app as any).onnxManager;
    const entry = await onnxMgr.loadONNXModel(
      dev,
      seg.asset,
      new Float32Array(cm.getCameraMatrix()),
      new Float32Array(cm.getProjectionMatrix()),
      `seq-${i}`,
      { staticInference: true },
    );
    if (!entry?.pointCloud) throw new Error('分段模型未注册 pointCloud');
    created = entry;
    // 加入 modelManager 后先隐藏，等换段时再显示（避免新段在 t=0 姿态插一帧）
    entry.visible = false;
    const pc = entry.pointCloud;
    const raw = await (await fetch(seg.motion)).arrayBuffer();
    const packed = new Uint32Array(raw);
    if (SIGMA_CAP > 0) clampMotionSigma(packed, SIGMA_CAP);
    pc.setMotionBuffer(dev, packed);
    const rec: SeqEntry = { id: entry.id, entry, pc };
    // 仅「预取」需要判定过期：预取完成时人可能已经拖走。按需跳段（prefetch=false）
    // 必须保留并交换，否则拖时间轴永远不换段（实测 timtalk 卡在首段）。
    const keepNow = new Set([seq?.idx ?? 0, ((seq?.idx ?? 0) + 1) % seq!.segs.length]);
    if (prefetch && !keepNow.has(i)) {
      console.log(`[web4D] 分段 ${i + 1} 预取已过期，回收`);
      try {
        onnxMgr.disposeModel(entry.id);
        (app as any)?.getModelManager?.()?.removeModel(entry.id);
      } catch { /* 已释放 */ }
      return null;
    }
    seq.cache.set(i, rec);
    seq.fails.delete(i);
    seq.lastTiming = { i, ms: Math.round(performance.now() - t0), prefetch };
    console.log(`[web4D] 分段 ${i + 1}/${seq.segs.length} 就绪（${seg.asset.split('/').pop()}，${seq.lastTiming.ms}ms）`);
    return rec;
  } catch (e) {
    // loadONNXModel 在抛错前可能已把模型注册进 modelManager（例如 motion 404）：
    // 不回收就会留下一个不可见、永不释放的模型（每段 ~100MB）。
    if (created?.id) {
      try {
        ((app as any)?.getONNXManager?.() ?? (app as any)?.onnxManager)?.disposeModel(created.id);
        (app as any)?.getModelManager?.()?.removeModel(created.id);
      } catch { /* 已释放 */ }
    }
    const f = seq?.fails.get(i) ?? { n: 0, until: 0 };
    f.n += 1;
    // 指数退避（1.5s → 3s → 6s … 上限 30s）：段文件缺失/网络抖动时避免逐帧重试
    f.until = performance.now() + Math.min(30000, 1500 * 2 ** (f.n - 1));
    seq?.fails.set(i, f);
    console.warn(`[web4D] 分段 ${i + 1} 加载失败（第 ${f.n}/${SEQ_MAX_FAILS} 次）`, e);
    setStatus(`第 ${i + 1}/${seq?.segs.length ?? '?'} 段加载失败（${f.n}/${SEQ_MAX_FAILS}），稍后重试`, true);
    return null;
  } finally {
    seq?.loading.delete(i);
  }
}

function seqSwap(i: number, rec: SeqEntry): void {
  if (!seq || !rec) return;
  const prevIdx = seq.idx;
  const prev = seq.cur;
  if (prev && prev.id !== rec.id) {
    try { prev.entry.visible = false; } catch { /* 已移除 */ }
  }
  rec.entry.visible = true;
  seq.cur = rec;
  seq.idx = i;
  native4dPC = rec.pc;
  const s = seq.segs[i];
  const abs = t * (seq.duration || ASSET.duration);
  rec.pc.setTime4D(localTimeAt(s, abs));
  // fixModel() 有 fixApplied 只跑一次，新段点云必须单独套同一张校正矩阵，
  // 否则画面会以未校正的 90°/180° 朝向出现（实测：换段后猫躺倒）。
  try { rec.pc.setTransform(Float32Array.from(POSE_MAT)); } catch { /* 不支持则保持原样 */ }
  // 释放策略：只保留「当前段 + 下一段（预取）」；跳段留下的旧缓存立即回收，
  // 否则来回拖时间轴会把 GPU 里的段越攒越多（每段 ~100MB）。
  const keep = new Set([i, nextIndex(i, seq.segs.length)]);
  const drop = (id: string, pc?: any) => setTimeout(() => {
    try {
      ((app as any)?.getONNXManager?.() ?? (app as any)?.onnxManager)?.disposeModel(id);
      (app as any)?.getModelManager?.()?.removeModel(id);
      // 排序缓存（约 20MB/段）不随 PC 释放，必须显式回收
      if (pc) (app as any)?.renderer?.releasePointCloud?.(pc);
    } catch { /* 资源已释放 */ }
  }, 600);
  for (const [k, r2] of [...seq.cache]) {
    if (keep.has(k)) continue;
    seq.cache.delete(k);
    if (prev && r2.id === prev.id) continue; // 由下面统一释放，避免重复 dispose
    drop(r2.id, r2.pc);
  }
  if (prev && prev.id !== rec.id && !keep.has(prevIdx)) {
    drop(prev.id, prev.pc);
  }
  setStatus(`分段流式 · 第 ${i + 1}/${seq.segs.length} 段 · 全片 ${(seq.duration || ASSET.duration).toFixed(1)}s`);
  // 短段（<3s）进入即预取下一段，避免 0.7s 尾段来不及加载回绕段
  if (s.dur < 3) {
    const nx = nextIndex(i, seq.segs.length);
    if (!seq.cache.has(nx) && !seq.loading.has(nx)) void seqLoad(nx, true);
  }
}

function seqTick(abs: number): void {
  if (!seq || seq.segs.length === 0) return;
  const segs = seq.segs;
  const idx = segmentIndexAt(segs, abs);
  const cooling = (k: number): boolean => {
    const f = seq?.fails.get(k);
    return !!f && performance.now() < f.until;
  };
  if (idx !== seq.idx) {
    const cached = seq.cache.get(idx);
    if (cached) {
      seqSwap(idx, cached);
    } else if (!seq.loading.has(idx) && !cooling(idx)) {
      void seqLoad(idx).then((rec) => {
        if (!rec || !seq) return;
        // 拖动中可能已经拖走：只有「当前 t 仍在目标段」才交换，否则回收，
        // 不然慢加载完成后会把画面拽回旧段（快速拖时间轴实测）。
        const now = t * (seq.duration || ASSET.duration);
        const want = segmentIndexAt(segs, now);
        if (want === idx) {
          seqSwap(idx, rec); // 没预取到时先接力，宁可跳过旧段尾巴也不黑屏
          return;
        }
        const keep = new Set([seq.idx, nextIndex(seq.idx, segs.length)]);
        if (!keep.has(idx)) {
          seq.cache.delete(idx);
          setTimeout(() => {
            try {
              ((app as any)?.getONNXManager?.() ?? (app as any)?.onnxManager)?.disposeModel(rec.id);
              (app as any)?.getModelManager?.()?.removeModel(rec.id);
              (app as any)?.renderer?.releasePointCloud?.(rec.pc);
            } catch { /* 已释放 */ }
          }, 600);
        }
      });
    }
  }
  const cur = segs[seq.idx];
  const next = nextIndex(seq.idx, segs.length);
  // 预取提前量：普通 5s 段在 40% 处开始；末段只有 0.7s（timtalk）时在进入时就预取回绕段，
  // 否则换段前只剩零点几秒，必然卡在加载上。
  if (abs - cur.start >= cur.dur * prefetchAt(cur.dur)
      && !seq.cache.has(next) && !seq.loading.has(next) && !cooling(next)) {
    void seqLoad(next, true);
  }
}

async function initSequence(): Promise<void> {
  try {
    const res = await fetch(SEQ_URL, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const mf = (await res.json()) as { v?: number; duration: number; segments: (SeqSeg & { asset: string; motion: string })[] };
    if (mf.v !== undefined && mf.v !== 1) throw new Error(`清单版本 v=${mf.v} 不支持（引擎只认 v=1）`);
    if (mf.v === undefined) console.warn('[web4D] 分区清单缺少 v 字段，按 v1 解析');
    // 段路径按「清单 URL」解析：清单里写相对路径（cat/00.onnx），
    // 由这里补上 /engine/models/4DGS/sequences/ —— 生产静态托管与 dev 中间件都成立。
    const mfUrl = new URL(SEQ_URL, location.href);
    const segs = (mf.segments || [])
      .filter((s) => s && s.asset && s.motion)
      .map((s) => ({ ...s, asset: new URL(s.asset, mfUrl).toString(), motion: new URL(s.motion, mfUrl).toString() }));
    if (segs.length < 2) throw new Error('清单段数不足');
    const entries: any[] = (app as any)?.getFullModels?.() ?? [];
    const cur = entries.find((m: any) => m?.pointCloud === native4dPC);
    seq = {
      segs,
      duration: Number(mf.duration) || ASSET.duration,
      idx: 0,
      cur: cur ? { id: cur.id, entry: cur, pc: native4dPC } : null,
      cache: new Map(),
      loading: new Set(),
      fails: new Map(),
      lastTiming: null,
    };
    if (cur) seq.cache.set(0, { id: cur.id, entry: cur, pc: native4dPC });
    if (Math.abs(seq.duration - ASSET.duration) > 0.05) {
      // 清单是唯一真源：宿主传错 duration 时以清单为准，否则整条时间轴整体快/慢
      console.warn(`[web4D] seq 全片 ${seq.duration}s 与 URL duration ${ASSET.duration}s 不一致，以清单为准`);
      cycleSeconds = seq.duration;
      (ASSET as any).duration = seq.duration;
      audioTarget();
    }
    (globalThis as any).__web4dSeq = () => ({ idx: seq?.idx, segs: seq?.segs.length, t, dur: ASSET.duration, cycle: cycleSeconds,
      loading: [...(seq?.loading ?? [])], cached: [...(seq?.cache.keys() ?? [])], lastTiming: seq?.lastTiming });
    console.log(`[web4D] 分段流式已启用：${segs.length} 段 / ${seq.duration.toFixed(1)}s`);
  } catch (e) {
    seq = null;
    // 关键：URL 的 duration 是「全片时长」。清单失败时必须回退到本段窗口，
    // 否则又回到 5s 数据按 50s 播放的旧 bug（头消失/拖影）。
    const why = e instanceof Error ? e.message : String(e);
    // 回退窗口：URL 未带 window（老链接/第三方宿主）时读首段 sidecar 的 duration，
    // 仍拿不到才保持原值并显式告警——绝不能把单段按全片时长播。
    let win = ASSET.windowDur && ASSET.windowDur > 0 ? ASSET.windowDur : 0;
    if (!win) {
      try {
        const res = await fetch(ASSET.url.replace(/\.onnx(\?|$)/i, '.meta.json$1'));
        if (res.ok) win = Number((await res.json()).duration) || 0;
      } catch { /* 无 sidecar */ }
    }
    if (win > 0) {
      cycleSeconds = win;
      (ASSET as any).duration = win;
    }
    console.warn('[web4D] 分段清单不可用，回退为本段窗口播放：', e);
    setStatus(`分段清单不可用（${why.slice(0, 40)}），已回退本段 ${cycleSeconds.toFixed(1)}s 循环`, true);
    postToHost({ type: 'warn', message: `分段清单不可用：${e instanceof Error ? e.message : String(e)}` });
  }
}

function applyTime(next: number) {
  t = ((next % 1) + 1) % 1;
  slider.value = t.toFixed(3);
  timeValue.textContent = t.toFixed(3);
  if (frameSeq) {
    // N 帧清单覆盖 (N-1)/fps 秒：按 time_00000..time_0000N-1 等间隔取最近帧，
    // 首尾帧是循环接缝（末帧==首帧姿态），round 保证每帧显示约 1/fps 秒。
    const fs = frameSeq;
    const last = fs.list.length - 1;
    const idx = Math.min(last, Math.max(0, Math.round(t * last)));
    fs.target = idx;
    if (fs.entries[idx]) {
      if (idx !== fs.index) showFrame(idx);
    } else if (!fs.failed.has(idx)) {
      // 目标帧还没预载到：保留上一帧画面，优先加载，到达后再切
      paintFrameStatus();
      void loadFrame(idx)
        .then(() => { if (frameSeq === fs && fs.target === idx) showFrame(idx); })
        .catch(() => { if (frameSeq === fs) paintFrameStatus(true); });
    } else {
      paintFrameStatus(true);
    }
    return;
  }
  // 原生 4D 路径不走 ONNX 时间（否则每帧触发一次推理，正是要消灭的开销）
  if (app && !ASSET.motion) app.setDynamicAnimationTime(t);
  // 原生 4D 路径：把归一化时间换算成资产时域秒数，写进 Time4D uniform。
  // 这一步就是「seek」的全部成本 —— 16 字节，零重传，下一帧即生效。
  if (native4dPC) {
    const abs = t * (seq ? (seq.duration || ASSET.duration) : cycleSeconds);
    if (seq) {
      seqTick(abs);
      const s = seq.segs[seq.idx];
      // 分段资产的 μT 是段内局部的 → uniform 写 t_abs - start
      native4dPC.setTime4D(localTimeAt(s, abs));
    } else {
      native4dPC.setTime4D(abs);
    }
  }
  if (!playing) syncAudio(true);
}

function loop(ts: number) {
  if (!playing) return;
  if (lastTs) {
    // 逐帧序列还在预载：先停住时间轴（首帧已可见），避免播放追着未加载帧跳。
    // 失败帧计入“已处理”，否则一帧坏就永远不开播。
    if (frameSeq) {
      const settled = frameSeq.entries.filter(Boolean).length + frameSeq.failed.size;
      if (settled < frameSeq.list.length) paintFrameStatus();
      else {
        const speed = Number(speedSelect.value) || 1;
        applyTime(t + ((ts - lastTs) / 1000) * speed / cycleSeconds);
        syncAudio(false);
      }
    } else {
      const speed = Number(speedSelect.value) || 1;
      applyTime(t + ((ts - lastTs) / 1000) * speed / cycleSeconds);
      syncAudio(false);
    }
  }
  lastTs = ts;
  rafId = requestAnimationFrame(loop);
}

function setPlaying(next: boolean) {
  playing = next;
  lastTs = 0;
  playBtn.textContent = playing ? '⏸ 暂停' : '▶ 播放';
  if (playing) {
    audioPlay();
    rafId = requestAnimationFrame(loop);
  } else {
    cancelAnimationFrame(rafId);
    audioPause();
  }
}

/**
 * 用户是否已接管视角。加载后的 60/600ms 机位兜底（覆盖 setupCameraForFirstModel
 * 的异步「贴脸」机位）只应在用户尚未交互时生效；否则用户拖到一半会被强制拉回，
 * 这就是「频繁乱动/跳一下」的第二个根因。点「重置视角」会显式清掉该标志。
 */
let userTookControl = false;

function applyCamera() {
  if (userTookControl) return;
  // App 的 setupCameraForFirstModel 会异步按点云 bbox 把相机放到「贴脸」位置，
  // 且会替换 camera 对象；因此在加载后多次重设，覆盖它的默认机位。
  // 资产自带原厂取景（settings.json 映射）时优先用它，否则回落到 DEFAULT_CAMERA。
  app?.getCameraManager?.()?.setCameraPosition?.(ASSET.cam ?? DEFAULT_CAMERA);
  orbitYawInited = false;   // 重置机位后重新按当前位置推导 yaw，避免跳变
}

/**
 * 用户提交的资产没有原厂 settings.json 取景，且不同动作的包围盒差异很大。
 * fit=1 时按点云 bbox 自动取景；否则沿用原厂/默认机位。
 * 只读 bbox 不重建相机，轨道控制器仍可继续拖拽/缩放。
 */
const FIT_CAM = new URLSearchParams(location.search).get('fit') === '1';
/** 上墙时保存的镜头 [px,py,pz,tx,ty,tz]（引擎世界系）；优先于 fit/默认机位。 */
const SAVED_CAM = (() => {
  const raw = new URLSearchParams(location.search).get('cam');
  if (!raw) return null;
  const v = raw.split(',').map(Number);
  return v.length === 6 && v.every(Number.isFinite) ? v : null;
})();

function applySavedCamera(): boolean {
  if (!SAVED_CAM || userTookControl) return false;
  const cm = app?.getCameraManager?.();
  const cam = cm?.getCamera?.();
  const ctl: any = cm?.getController?.();
  if (!cm || !cam?.positionV || !ctl?.center) return false;
  ctl.center[0] = SAVED_CAM[3]; ctl.center[1] = SAVED_CAM[4]; ctl.center[2] = SAVED_CAM[5];
  if (ctl.shift) { ctl.shift[0] = 0; ctl.shift[1] = 0; }
  if (ctl.rotation) { ctl.rotation[0] = 0; ctl.rotation[1] = 0; ctl.rotation[2] = 0; }
  if ('scroll' in ctl) ctl.scroll = 0;
  cam.positionV[0] = SAVED_CAM[0];
  cam.positionV[1] = SAVED_CAM[1];
  cam.positionV[2] = SAVED_CAM[2];
  orbitYawInited = false;
  return true;
}
/** 提交页把该动作 ONNX 的 pos_bbox（归一化后）带进来：动态点云的 bbox 是固定 [-1,1] 占位值，不能用于取景。 */
const FIT_BBOX = (() => {
  const raw = new URLSearchParams(location.search).get('bbox');
  if (!raw) return null;
  const v = raw.split(',').map(Number);
  return v.length === 6 && v.every(Number.isFinite) ? v : null;
})();

function fitPoint(m: ArrayLike<number>, p: ArrayLike<number>): [number, number, number] {
  const x = p[0], y = p[1], z = p[2];
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}

function fitCamera(): boolean {
  if (!FIT_CAM || userTookControl) return false;
  const pc = allPointClouds()[0];
  let lo: number[];
  let hi: number[];
  if (FIT_BBOX) {
    lo = FIT_BBOX.slice(0, 3);
    hi = FIT_BBOX.slice(3, 6);
  } else {
    const bbox = pc?.bbox;
    if (!bbox) return false;
    lo = [bbox.min[0], bbox.min[1], bbox.min[2]];
    hi = [bbox.max[0], bbox.max[1], bbox.max[2]];
  }
  // 变换 8 个角点后再取包围盒：rot/pos/scale 之后才是屏幕里真正的位置。
  const worldLo = [Infinity, Infinity, Infinity];
  const worldHi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < 8; i++) {
    const q = fitPoint(POSE_MAT, [
      i & 1 ? hi[0] : lo[0],
      i & 2 ? hi[1] : lo[1],
      i & 4 ? hi[2] : lo[2],
    ]);
    for (let k = 0; k < 3; k++) {
      worldLo[k] = Math.min(worldLo[k], q[k]);
      worldHi[k] = Math.max(worldHi[k], q[k]);
    }
  }
  const c = [0, 1, 2].map((k) => (worldLo[k] + worldHi[k]) / 2);
  const half = [0, 1, 2].map((k) => Math.max((worldHi[k] - worldLo[k]) / 2, 1e-3));

  const cm = app?.getCameraManager?.();
  const cam = cm?.getCamera?.();
  if (!cm || !cam?.positionV) return false;

  const rawFov = Number(cm.getFrustumInfo?.()?.fov);
  // 隐藏 iframe/首帧时投影矩阵可能还没建立：fov 可能是 0、巨大角度或 NaN，
  // 都会把 dist 算成 1e13 量级。只接受 6°–115° 的合理范围。
  const fovY = Number.isFinite(rawFov) && rawFov > 0.1 && rawFov < 2.0 ? rawFov : (50 * Math.PI) / 180;
  const rawAspect = Number(cm.getViewportInfo?.()?.aspect);
  const aspect = Number.isFinite(rawAspect) && rawAspect > 0.1 ? rawAspect : 16 / 9;
  const fovX = 2 * Math.atan(Math.tan(fovY / 2) * aspect);
  const dist = Math.max(half[1] / Math.tan(fovY / 2), half[0] / Math.tan(fovX / 2)) * 1.12 + half[2];
  (globalThis as any).__web4dFitInfo = { fovY, aspect, half: [...half], dist, center: [...c] };

  // 轨道中心必须同步到 bbox 中心，否则控制器下一帧仍绕原点转。
  const ctl: any = cm.getController?.();
  if (ctl?.center) {
    ctl.center[0] = c[0]; ctl.center[1] = c[1]; ctl.center[2] = c[2];
    if (ctl.shift) { ctl.shift[0] = 0; ctl.shift[1] = 0; }
    if (ctl.rotation) { ctl.rotation[0] = 0; ctl.rotation[1] = 0; ctl.rotation[2] = 0; }
    if ('scroll' in ctl) ctl.scroll = 0;
  }
  cam.positionV[0] = c[0];
  cam.positionV[1] = c[1] + half[1] * 0.08;
  cam.positionV[2] = c[2] + dist;
  orbitYawInited = false;
  return true;
}

function rayBox(origin: number[], dir: number[], lo: number[], hi: number[]): number | null {
  let tmin = -Infinity;
  let tmax = Infinity;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(dir[i]) < 1e-9) {
      if (origin[i] < lo[i] || origin[i] > hi[i]) return null;
      continue;
    }
    let t1 = (lo[i] - origin[i]) / dir[i];
    let t2 = (hi[i] - origin[i]) / dir[i];
    if (t1 > t2) [t1, t2] = [t2, t1];
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return null;
  }
  if (tmax < 0) return null;
  return tmin >= 0 ? tmin : tmax;
}

/** 双击重定心：射线打到当前模型的 world AABB，保持相机位置，只移动 orbit target。 */
function onCanvasDoubleClick(e: MouseEvent): void {
  const canvas = document.getElementById('canvas');
  if (!canvas || e.target !== canvas || !app) return;
  const cm = app.getCameraManager?.();
  const cam = cm?.getCamera?.();
  if (!cm || !cam) return;
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const ndcX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
  const ndcY = 1 - ((e.clientY - rect.top) / rect.height) * 2;
  const fov = Number(cm.getFrustumInfo?.()?.fov) || (50 * Math.PI) / 180;
  const aspect = rect.width / rect.height;
  const tanY = Math.tan(fov / 2);
  const tanX = tanY * aspect;

  const origin = [cam.positionV[0], cam.positionV[1], cam.positionV[2]];
  const orbitCenter = cm.getOrbitCenter?.() || [0, 0, 0];
  let forward: [number, number, number] = [
    orbitCenter[0] - origin[0], orbitCenter[1] - origin[1], orbitCenter[2] - origin[2],
  ];
  let flen = Math.hypot(forward[0], forward[1], forward[2]);
  if (flen < 1e-6) forward = [0, 0, -1]; else forward = [forward[0] / flen, forward[1] / flen, forward[2] / flen];
  let right: [number, number, number] = [
    forward[1] * 0 - forward[2] * 1,
    forward[2] * 0 - forward[0] * 0,
    forward[0] * 1 - forward[1] * 0,
  ];
  let rlen = Math.hypot(right[0], right[1], right[2]);
  if (rlen < 1e-6) right = [1, 0, 0]; else right = [right[0] / rlen, right[1] / rlen, right[2] / rlen];
  const up: [number, number, number] = [
    right[1] * forward[2] - right[2] * forward[1],
    right[2] * forward[0] - right[0] * forward[2],
    right[0] * forward[1] - right[1] * forward[0],
  ];
  let dir: [number, number, number] = [
    forward[0] + right[0] * ndcX * tanX + up[0] * ndcY * tanY,
    forward[1] + right[1] * ndcX * tanX + up[1] * ndcY * tanY,
    forward[2] + right[2] * ndcX * tanX + up[2] * ndcY * tanY,
  ];
  const len = Math.hypot(dir[0], dir[1], dir[2]) || 1;
  dir = [dir[0] / len, dir[1] / len, dir[2] / len];

  const pcs = allPointClouds();
  const candidates = native4dPC && pcs.includes(native4dPC) ? [native4dPC] : pcs;
  let bestT = Infinity;
  let bestPoint: [number, number, number] | null = null;
  for (const pc of candidates) {
    let lo = [Infinity, Infinity, Infinity];
    let hi = [-Infinity, -Infinity, -Infinity];
    // bbox 是源模型坐标；屏幕里还叠加了 POSE_MAT（rot/pos/scale）。
    for (let i = 0; i < 8; i++) {
      const p = fitPoint(POSE_MAT, [
        i & 1 ? pc.bbox.max[0] : pc.bbox.min[0],
        i & 2 ? pc.bbox.max[1] : pc.bbox.min[1],
        i & 4 ? pc.bbox.max[2] : pc.bbox.min[2],
      ]);
      lo = [Math.min(lo[0], p[0]), Math.min(lo[1], p[1]), Math.min(lo[2], p[2])];
      hi = [Math.max(hi[0], p[0]), Math.max(hi[1], p[1]), Math.max(hi[2], p[2])];
    }
    const t = rayBox(origin, dir, lo, hi);
    if (t !== null && t < bestT) {
      bestT = t;
      bestPoint = [origin[0] + dir[0] * t, origin[1] + dir[1] * t, origin[2] + dir[2] * t];
    }
  }
  if (!bestPoint) return;

  const ctl: any = cm.getController?.();
  if (ctl?.center) {
    ctl.center[0] = bestPoint[0]; ctl.center[1] = bestPoint[1]; ctl.center[2] = bestPoint[2];
    if (ctl.shift) { ctl.shift[0] = 0; ctl.shift[1] = 0; }
    if (ctl.rotation) { ctl.rotation[0] = 0; ctl.rotation[1] = 0; ctl.rotation[2] = 0; }
    if ('scroll' in ctl) ctl.scroll = 0;
  }
  userTookControl = true;
  orbitHeld = true;
  orbitPausedUntil = Number.POSITIVE_INFINITY;
  orbitYawInited = false;
  e.preventDefault();
  setStatus(`镜头已对准：${bestPoint.map((v) => v.toFixed(2)).join(', ')}`);
  console.log('[web4D] double-click recenter', bestPoint);
}

/** 提交资产走 fit，其余资产保持原厂机位；fit 失败时回落到默认机位。 */
function applyOrFitCamera() {
  if (applySavedCamera()) return;
  if (FIT_CAM && fitCamera()) return;
  applyCamera();
}

// ---- 自动环绕 -------------------------------------------------------------
// 对应原厂 settings.json 的 animTracks.cameraAnim（rocket 34s 绕 target 转一圈）。
// 4DGS 是「静态场景 + 相机运动」时（如 4DV rocket），只给固定机位会让用户以为模型
// 不完整/倒立；自动环绕把整圈都展示出来。真运动资产默认不开环绕（避免双重运动飘逸）。
// 用户按住画布期间完全让位，松手后等惯性衰减再恢复；滚轮让位 3.5s。
let orbitYaw = 0;
let orbitYawInited = false;
let orbitPausedUntil = 0;
let orbitRafId = 0;
let orbitLastTs = 0;
let orbitEnabled = ASSET.autoOrbit;
/**
 * 左键在画布上按住期间绝对不碰相机。
 * 旧实现只在 pointerdown 时设 `now+3500ms`：拖拽超过 3.5s 环绕就会在用户
 * 仍按着鼠标时恢复，和 controller 同时写 cam.positionV —— 这正是「拖着拖着
 * 镜头跳一下 / 乱动」的根因。现在改为按下即无限让位，松手后再恢复。
 */
let orbitHeld = false;

function autoOrbitStep(dtMs: number) {
  // 内嵌模式视角默认由宿主 (view,time) 驱动，不能两边抢相机；
  // 仅当作品墙显式 selforbit=1（iframe 自身即播放器、宿主不控视角）才放行。
  if ((EMBED && !SELF_ORBIT) || !orbitEnabled) return;
  if (orbitHeld) return;
  if (performance.now() < orbitPausedUntil) return;
  const cm = app?.getCameraManager?.();
  const cam = cm?.getCamera?.();
  if (!cm || !cam) return;
  const center = cm.getOrbitCenter?.() || [0, 0, 0];
  const p = cam.positionV;
  const dx = p[0] - center[0], dy = p[1] - center[1], dz = p[2] - center[2];
  const r = Math.max(Math.hypot(dx, dy, dz), 0.05);
  const elev = Math.max(-1.2, Math.min(1.2, Math.asin(Math.max(-1, Math.min(1, dy / r)))));
  if (!orbitYawInited) { orbitYaw = Math.atan2(dx, dz); orbitYawInited = true; }
  orbitYaw += (dtMs / 1000) * ((Math.PI * 2) / ORBIT_SECONDS);
  const rXZ = r * Math.cos(elev);
  p[0] = center[0] + rXZ * Math.sin(orbitYaw);
  p[1] = center[1] + r * Math.sin(elev);
  p[2] = center[2] + rXZ * Math.cos(orbitYaw);
}

function orbitLoop(ts: number) {
  const dtMs = orbitLastTs ? Math.min(ts - orbitLastTs, 100) : 0;
  orbitLastTs = ts;
  autoOrbitStep(dtMs);
  orbitRafId = requestAnimationFrame(orbitLoop);
}

/** 画布上的指针按下：进入「按住不让位」状态。点 UI 按钮不该打断展示。 */
function onCanvasPointerDown(e: PointerEvent) {
  if (e.target !== document.getElementById('canvas')) return;
  userTookControl = true;
  orbitHeld = true;
  orbitPausedUntil = Number.POSITIVE_INFINITY;
}

/** 松手：等 controller 的旋转/缩放惯性（applyDecay）衰减后再恢复环绕。 */
function releaseAutoOrbit() {
  if (!orbitHeld) return;
  orbitHeld = false;
  orbitPausedUntil = performance.now() + 1200;
  // 按松手后的实际机位重新推导 yaw，避免恢复瞬间角度突变
  orbitYawInited = false;
}

/** 滚轮：只刷新让位窗口，不进入 held 状态（滚轮没有 pointerup 配对）。 */
function onCanvasWheel(e: WheelEvent) {
  if (e.target !== document.getElementById('canvas')) return;
  userTookControl = true;
  orbitPausedUntil = performance.now() + 3500;
}

// ---------------------------------------------------------------------------
// 宿主桥接（v0.9.7 起走协议层）
//
// 旧实现是这个文件里手写的一段 `window.addEventListener('message')`，只认
// `frame / resetView / ping` 三条消息，且 `postMessage(..., '*')` 不校验 origin。
// 现在把「校验 / 版本 / origin / 回执 / 事件」全部交给 `embed/bridge.ts`，
// 这里只实现 handlers —— 协议改了不用动渲染，渲染改了不用动协议。
// ---------------------------------------------------------------------------
function postToHost(msg: Record<string, unknown>) {
  bridge?.notify(msg as Record<string, unknown> & { type: string });
}

/**
 * 把宿主归一化视角（0..1）映射成绕世界 Y 轴的一圈。
 * 直接改相机位置而不是调 setCameraPosition（后者每帧会打日志）；
 * orbit controller 每帧由 position/center 反推 forward 并重算 rotationQ，
 * 因此写入的位置会被保留，俯仰角与缩放半径也一并保留。
 */
function setHostView(viewNorm: number): boolean {
  const cm = app?.getCameraManager?.();
  const cam = cm?.getCamera?.();
  if (!cm || !cam) return false;
  const center = cm.getOrbitCenter?.() || [0, 0, 0];
  const p = cam.positionV;
  const dx = p[0] - center[0], dy = p[1] - center[1], dz = p[2] - center[2];
  const r = Math.max(Math.hypot(dx, dy, dz), 0.05);
  const elev = Math.max(-1.2, Math.min(1.2, Math.asin(Math.max(-1, Math.min(1, dy / r)))));
  const yaw = clampView(Number(viewNorm)) * Math.PI * 2;
  const rXZ = r * Math.cos(elev);
  p[0] = center[0] + rXZ * Math.sin(yaw);
  p[1] = center[1] + r * Math.sin(elev);
  p[2] = center[2] + rXZ * Math.cos(yaw);
  return true;
}

let lastHostView: number | null = null;
// 只有资产真正加载完才算就绪；否则会在模型加载途中误报 ready（假绿）
let viewerReady = false;
let viewerPointCount = 0;
/** WebGPU 不可用/初始化失败 —— 决定上报 E_NO_WEBGPU 还是 E_ASSET_FETCH */
let gpuFailed = false;

const assetInfo = (): AssetInfo | null => {
  if (!viewerReady) return null;
  if (frameSeq) {
    return { main: FRAMES_URL, duration: ASSET.duration, name: ASSET.name, backend: 'static-3dgs-sequence' };
  }
  const info: AssetInfo = {
    main: MODEL_URL,
    duration: ASSET.duration,
    name: ASSET.name,
    backend: native4dPC && ASSET.motion ? 'native4d' : 'static',
  };
  if (ASSET.motion) info.motion = ASSET.motion;
  return info;
};

/**
 * 截图。WebGPU 的交换链在 present 之后会被清空，所以必须**在 rAF 里立刻拷**；
 * 拷完要检测内容，全空就抛 E_SNAPSHOT_BLANK —— 返回一张透明 PNG 比报错更糟，
 * 宿主会把它当缩略图存下来，事后没人知道为什么图是空的。
 */
// WebGPU 画布的交换链在 present 后立即清空，toDataURL/createImageBitmap 常取到空帧。
// 用 captureStream(0) + requestFrame 在合成前抓一帧（不改上游渲染循环）；失败再回退 bitmap。
let capturePipe: { track: MediaStreamTrack; video: HTMLVideoElement } | null = null;
async function grabFrame(src: HTMLCanvasElement): Promise<HTMLVideoElement | ImageBitmap> {
  try {
    if (!capturePipe) {
      const stream = (src as HTMLCanvasElement & { captureStream?: (fps?: number) => MediaStream })
        .captureStream?.(0);
      if (!stream) throw new Error('captureStream 不可用');
      const track = stream.getVideoTracks()[0];
      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.srcObject = stream;
      await video.play().catch(() => {});
      capturePipe = { track, video };
    }
    (capturePipe.track as MediaStreamTrack & { requestFrame?: () => void }).requestFrame?.();
    await new Promise((r) => setTimeout(r, 90));
    if (capturePipe.video.videoWidth > 0) return capturePipe.video;
    throw new Error('captureStream 无帧');
  } catch {
    return await new Promise<ImageBitmap>((resolve, reject) => {
      requestAnimationFrame(() => createImageBitmap(src).then(resolve, reject));
    });
  }
}
async function captureCanvas(scale: number): Promise<{ dataUrl: string; width: number; height: number }> {
  const src = document.getElementById('canvas') as HTMLCanvasElement | null;
  if (!src || !src.width || !src.height) {
    throw Object.assign(new Error('画布尚未创建'), { code: 'E_UNSUPPORTED' as ErrorCode });
  }
  const bmp = await grabFrame(src);
  const bw = bmp instanceof HTMLVideoElement ? bmp.videoWidth : bmp.width;
  const bh = bmp instanceof HTMLVideoElement ? bmp.videoHeight : bmp.height;
  const w = Math.max(1, Math.round(bw * (Number.isFinite(scale) ? scale : 1)));
  const h = Math.max(1, Math.round(bh * (Number.isFinite(scale) ? scale : 1)));
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const ctx = out.getContext('2d');
  if (!ctx) throw Object.assign(new Error('2D 上下文不可用'), { code: 'E_UNSUPPORTED' as ErrorCode });
  ctx.drawImage(bmp, 0, 0, w, h);

  // 抽样检测：既不透明也不发亮 ⇒ 认为是空帧
  const px = ctx.getImageData(0, 0, w, h).data;
  let seen = 0;
  for (let i = 0; i < px.length; i += 4 * 61) {
    if (px[i + 3] > 8 || px[i] > 8 || px[i + 1] > 8 || px[i + 2] > 8) {
      if (++seen > 6) break;
    }
  }
  if (seen <= 6) {
    throw Object.assign(new Error('截图取到空帧'), { code: 'E_SNAPSHOT_BLANK' as ErrorCode });
  }
  return { dataUrl: out.toDataURL('image/png'), width: w, height: h };
}

let bridge: Bridge | null = null;

if (EMBED) {
  bridge = createBridge({
    statsIntervalMs: 1000,
    handlers: {
      seek(t) {
        if (!viewerReady) return 0;
        const nt = normalizeTime(t);
        applyTime(nt);
        return nt;
      },
      play() {
        setPlaying(true);
        return true;
      },
      pause() {
        setPlaying(false);
        return false;
      },
      setView(view) {
        // 只有宿主视角真的变化时才接管相机；否则把控制权留给 iframe 内原生 6DoF 拖拽。
        const v = clampView(view);
        if (lastHostView !== null && Math.abs(v - lastHostView) < 1e-4) return true;
        if (!setHostView(v)) return false;
        lastHostView = v;
        return true;
      },
      resetView() {
        if (!app) return false;
        userTookControl = false;
        applyOrFitCamera();
        lastHostView = null;
        return true;
      },
      setRotation(preset: RotationPreset) {
        return setRotPreset(preset);
      },
      snapshot(scale) {
        return captureCanvas(scale);
      },
      getStats() {
        const fpsEl = document.getElementById('fps');
        const fps = Number(fpsEl?.textContent) || 0;
        return { fps, activePoints: viewerPointCount };
      },
      getAsset() {
        return assetInfo();
      },
      /**
       * 能力集必须是**静态能力**（这台播放器/这个浏览器支持什么），
       * 不能夹带加载进度相关的状态。踩过的坑：`native4d: !!native4dPC` 在 hello
       * 时刻恒为 false（那时 motion 还没挂载），宿主据此以为"不支持 4D"，
       * 而 readiness 事件里又说 backend=native4d —— 自相矛盾。
       * 「这个资产实际用了哪条路」由 `ready.asset.backend` 回答。
       */
      getCapabilities(): Omit<Capabilities, 'originPolicy'> {
        return {
          protocolVersion: PROTOCOL_VERSION,
          viewer: VIEWER_BUILD,
          webgpu: !gpuFailed && typeof navigator !== 'undefined' && !!navigator.gpu,
          native4d: true,
          cameraControl: true,
          snapshot: true,
          // 这里是 embed 协议的「主资产格式」能力集，不是本播放器能打开的全部格式。
          // GLB / glTF 由 /assets-lab.html 独立页面承载；protocol.ts 的 KNOWN_FORMATS
          // 也不含 glb，写进来会被 validateCapabilities 过滤，还会误导宿主把 GLB
          // 当成主资产传进来。故刻意不扩展此列表。
          formats: ['4dgs', 'onnx', 'ftgs.ply', 'ply', 'spz', 'splat', 'sog'],
          rotation: true,
          brand: BRAND_ID,
        };
      },
      dispose() {
        setPlaying(false);
        if (orbitRafId) cancelAnimationFrame(orbitRafId);
        orbitRafId = 0;
        bridge?.destroy();
      },
    },
  });
  console.log(`[web4D] 嵌入协议 v${PROTOCOL_VERSION} 已就绪 · origin 策略 ${bridge.originPolicy}`);
}

function bindUI() {
  const assetSelect = el('assetSelect') as HTMLSelectElement;
  if (assetKey === 'host') {
    // 宿主注入资产：内置资产表不适用，禁掉切换（换资产必须由宿主重新导航，
    // 因为引擎的模型注册/pointCloud 生命周期不能安全热替换）
    const only = document.createElement('option');
    only.value = 'host';
    only.textContent = `宿主注入 · ${ASSET.name}`;
    assetSelect.innerHTML = '';
    assetSelect.appendChild(only);
    assetSelect.disabled = true;
  } else {
    assetSelect.value = assetKey;
  }
  assetSelect.addEventListener('change', () => {
    // 重新加载整页，避免 App 内部多次 loadONNXModel 造成状态残留；
    // 用 URLSearchParams 保留 embed / fix 等其它参数，别把它们冲掉
    const q = new URLSearchParams(location.search);
    q.set('model', assetSelect.value);
    location.search = q.toString();
  });

  // 坐标校正下拉：切换后带参数重载，便于现场对比哪种朝向正确
  const fixSelect = document.getElementById('fixSelect') as HTMLSelectElement | null;
  if (fixSelect) {
    fixSelect.value = FIX_TABLE[FIX_KEY] ? FIX_KEY : 'auto';
    fixSelect.addEventListener('change', () => {
      const q = new URLSearchParams(location.search);
      q.set('fix', fixSelect.value);
      location.search = q.toString();
    });
  }
  el('assetName').textContent = ASSET.name;
  el('assetCount').textContent = ASSET.count;
  const shEl = document.getElementById('assetSh');
  if (shEl) shEl.textContent = ASSET.sh ?? 'DC only（无高阶球谐）';
  el('assetSource').textContent = ASSET.source;

  slider.addEventListener('input', () => {
    if (playing) setPlaying(false);
    applyTime(Number(slider.value));
  });

  playBtn.addEventListener('click', () => setPlaying(!playing));
speedSelect.addEventListener('change', () => {
  if (audioEl) audioEl.playbackRate = Number(speedSelect.value) || 1;
});

  speedSelect.addEventListener('change', () => {
    lastTs = 0;
    setStatus(`播放速度 ${speedSelect.value}×`);
  });

  el('resetViewBtn').addEventListener('click', () => {
    userTookControl = false;   // 显式交还控制权，否则 applyCamera 会被守卫挡掉
    applyOrFitCamera();
    setStatus('视角已重置');
  });

  const orbitBtn = el('orbitBtn');
  // 资产语义变了（真运动资产默认不环绕），按钮初始文案必须跟着真实状态走，
  // 否则显示「暂停环绕」却根本没在转，用户点一下反而打开了环绕。
  orbitBtn.textContent = orbitEnabled ? '暂停环绕' : '继续环绕';
  orbitBtn.addEventListener('click', () => {
    orbitEnabled = !orbitEnabled;
    orbitBtn.textContent = orbitEnabled ? '暂停环绕' : '继续环绕';
    if (orbitEnabled) {
      orbitPausedUntil = 0;      // 立刻恢复，不等拖拽让位窗口
      orbitYawInited = false;    // 按当前机位重新推导 yaw，避免跳变
    }
    setStatus(orbitEnabled ? '自动环绕中' : '已暂停自动环绕');
  });

  // ---- 模型旋转工具 --------------------------------------------------------
  document.querySelectorAll<HTMLButtonElement>('.rot-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const axis = (btn.dataset.axis || 'x') as 'x' | 'y' | 'z';
      const deg = Number(btn.dataset.deg || 0);
      if (rotateModel(axis, deg)) {
        setStatus(`模型已绕 ${axis.toUpperCase()} 轴旋转 ${deg > 0 ? '+' : ''}${deg}°`);
      } else {
        setStatus('旋转失败：模型尚未加载完成', true);
      }
    });
  });
  el('resetRotBtn').addEventListener('click', () => {
    resetModelRotation();
    setStatus('模型朝向已复位');
  });
  document.querySelectorAll<HTMLButtonElement>('.rot-preset').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.preset || 'base';
      if (setRotPreset(key)) {
        setStatus(`朝向预设 → ${ROT_PRESETS[key]?.label ?? key}`);
        dumpTransforms();
      } else {
        setStatus('预设失败：模型尚未加载完成', true);
      }
    });
  });
  updateRotLine();

  togglePanel.addEventListener('click', () => {
    const collapsed = sidePanel.classList.toggle('collapsed');
    togglePanel.textContent = collapsed ? '‹' : '›';
  });

  el('closeError').addEventListener('click', () => el('errorModal').classList.add('hidden'));
}

/**
 * 挂载原生 4D 运动学数据（motion.bin）。
 *
 * 走通之后的性质：
 *   - ONNX 只推理一次，产出静态基准（pos0 + base opacity + cov6）
 *   - motion/muT/sigmaT 一次性上传 GPU，此后永不重传
 *   - 每帧只写 16B 的 Time4D uniform → seek 与拖视角同成本
 */
async function attachNative4D(
  source: string | { motionBin: Uint8Array; points: number },
): Promise<void> {
  setStatus('加载 4D 运动学数据 …');

  // ① device：优先取 renderer 的（与 pointCloud 的 buffer 必然是同一个 device），
  //    再退回 app.gpu.device。两者都是 TS private，运行时可达。
  const dev: GPUDevice | undefined =
    (app as any)?.renderer?.device ?? (app as any)?.gpu?.device;

  // ② pointCloud：app.getModels() 返回的是 ModelInfo（**不含 pointCloud**），
  //    必须用 getFullModels()/getModelWithPointCloud() 才能拿到 ModelEntry.pointCloud。
  const pc = await waitForPointCloud();
  if (!dev || !pc) {
    const why = [
      `device=${dev ? 'ok' : 'null'}`,
      `pointCloud=${pc ? 'ok' : 'null'}`,
      `models=${((app as any)?.getFullModels?.() ?? []).length}`,
    ].join(' / ');
    throw new Error(`原生 4D 挂载失败：拿不到 device 或 pointCloud（${why}）`);
  }
  if (typeof pc.setMotionBuffer !== 'function') {
    throw new Error(`原生 4D 挂载失败：pointCloud 类型不支持（${pc.constructor?.name ?? '?'}）`);
  }

  // motion 来源两种：URL（onnx+motion.bin 双文件路径）或内存（.4dgs 容器路径，
  // toMotionBin() 产出的契约字节直挂，免二次网络请求）
  let raw: ArrayBuffer;
  if (typeof source === 'string') {
    const res = await fetch(source);
    if (!res.ok) throw new Error(`motion.bin 加载失败：HTTP ${res.status}`);
    raw = await res.arrayBuffer();
  } else {
    raw = source.motionBin.slice().buffer as ArrayBuffer;
  }
  let packed = new Uint32Array(raw);
  const filePoints = packed.length / 3;
  const cloudPoints: number = pc.numPoints || filePoints;

  // numPoints 取的是引擎的 maxPoints（可能按 buffer 对齐/上限放大），因此不要求严格相等：
  //   filePoints < cloudPoints → 尾部补 0（motion=0 且 sigmaT=0 即永久静止，安全）
  //   filePoints > cloudPoints → 截断到点云容量
  if (filePoints < cloudPoints) {
    console.warn(
      `[web4D] motion.bin 点数 ${filePoints} < 点云容量 ${cloudPoints}，尾部补零（这些点保持静止）`
    );
    const padded = new Uint32Array(cloudPoints * 3);
    padded.set(packed);
    packed = padded;
  } else if (filePoints > cloudPoints) {
    console.warn(
      `[web4D] motion.bin 点数 ${filePoints} > 点云容量 ${cloudPoints}，截断多余部分`
    );
    packed = packed.subarray(0, cloudPoints * 3);
  }

  if (SIGMA_CAP > 0) {
    const { changed } = clampMotionSigma(packed, SIGMA_CAP);
    if (changed) console.log(`[web4D] σT 上限 ${SIGMA_CAP}s：收紧 ${changed} 点（幽灵雾刺抑制）`);
  }
  pc.setMotionBuffer(dev, packed);
  native4dPC = pc;
  // 拿到点云引用的第一时间就摆正：此时画面还没开始播放，不会出现"先倒一下再转过来"
  fixModel();
  updateRotLine();
  console.log(
    `[web4D] 原生 4D 已挂载 ${cloudPoints} 点 · motion ${(raw.byteLength / 1048576).toFixed(2)} MB · ` +
    `seek 成本 = 一个 uniform`
  );
}

/**
 * 轮询等待 ONNX 模型注册进 modelManager 并拿到 pointCloud。
 *
 * 时序风险：onnx-manager 是在 inference 完成后才 addModel，而 static 路径
 * （我们用的这条）注册时机比 dynamic 更晚；若紧接着读会读到空数组。
 */
async function waitForPointCloud(timeoutMs = 5000): Promise<any | null> {
  const deadline = performance.now() + timeoutMs;
  let lastCount = -1;
  while (performance.now() < deadline) {
    const entries: any[] = (app as any)?.getFullModels?.() ?? [];
    if (entries.length !== lastCount) {
      lastCount = entries.length;
      console.log(`[web4D] modelManager 现有 ${entries.length} 个模型：`,
        entries.map((m: any) => `${m?.modelType}/${m?.pointCloud?.constructor?.name ?? '-'}`).join(', ') || '(空)');
    }
    const hit =
      entries.find((m: any) => m?.modelType === 'onnx' && m?.pointCloud) ??
      entries.find((m: any) => m?.pointCloud);
    if (hit?.pointCloud) return hit.pointCloud;
    await new Promise((r) => setTimeout(r, 80));
  }
  return null;
}

/** 向上报加载进度；宿主用它做进度条，别让用户对着黑屏猜 */
function progress(phase: 'init' | 'download' | 'infer' | 'attach' | 'done', ratio: number, message?: string) {
  postToHost({ type: 'progress', phase, ratio, ...(message ? { message } : {}) });
}

/** Mode C：加载逐帧静态 3DGS 清单。首帧同步就绪，其余帧后台按需加载。 */
let frameLoadChain: Promise<any> = Promise.resolve();

function nearestFrame(fs: FrameSeqState): number {
  const n = fs.list.length;
  for (let d = 1; d < n; d++) {
    const a = fs.target + d;
    if (a < n && !fs.entries[a] && !fs.failed.has(a)) return a;
    const b = fs.target - d;
    if (b >= 0 && !fs.entries[b] && !fs.failed.has(b)) return b;
  }
  return -1;
}

function frameStatus(): string {
  const fs = frameSeq!;
  const loaded = fs.entries.filter(Boolean).length;
  if (loaded >= fs.list.length) {
    return `就绪 · ${fs.list.length} 帧逐帧 3DGS · 约 ${viewerPointCount} 点/帧 · 拖时间轴逐帧播放`;
  }
  if (!fs.entries[fs.target]) {
    if (fs.failed.has(fs.target)) {
      return `第 ${fs.target + 1}/${fs.list.length} 帧加载失败 · 已保留上一帧（已就绪 ${loaded} 帧）`;
    }
    return `正在加载第 ${fs.target + 1}/${fs.list.length} 帧…（已就绪 ${loaded} 帧，后台预载中）`;
  }
  return `就绪 · 第 ${fs.index + 1}/${fs.list.length} 帧 · 后台预载 ${loaded}/${fs.list.length}`;
}

function paintFrameStatus(error = false) {
  if (frameSeq) setStatus(frameStatus(), error);
}

function showFrame(idx: number) {
  const fs = frameSeq;
  if (!fs) return;
  const e = fs.entries[idx];
  if (!e) return;
  for (let i = 0; i < fs.entries.length; i++) {
    const it = fs.entries[i];
    if (it) it.visible = i === idx;
  }
  fs.index = idx;
  viewerPointCount = e.pointCount || viewerPointCount;
  paintFrameStatus();
}

function loadFrame(i: number): Promise<any> {
  const fs = frameSeq;
  if (!fs) return Promise.reject(new Error('无逐帧序列'));
  const existing = fs.entries[i];
  if (existing) return Promise.resolve(existing);
  const inflight = fs.loads.get(i);
  if (inflight) return inflight;
  const p = frameLoadChain.then(async () => {
    // 串行链上可能已被别的请求加载完
    if (frameSeq?.entries[i]) return frameSeq.entries[i];
    const urlFrame = new URL(fs.list[i].asset, fs.base).toString();
    const before = (app.getFullModels?.() ?? []).length;
    await app.loadGaussian(urlFrame);
    const all = app.getFullModels?.() ?? [];
    // app.loadModel 内部会吞掉加载异常（只弹 showError），这里用注册数量判定成败
    if (all.length !== before + 1) throw new Error(`帧 ${i + 1} 加载失败：${fs.list[i].asset}`);
    const e = all[all.length - 1];
    if (!e) throw new Error(`帧 ${i} 未注册`);
    e.visible = false;
    // fixModel() 的 fixApplied 只跑一次：之后后台加载的帧必须自己继承当前模型变换，
    // 否则未套 FIX 的帧会倒立/错位（实测第 2 帧起倒立）。
    // 以已加载帧的 transform 为准，兼容用户在加载期间手动旋转/预设。
    const refPc = fs.entries.find(Boolean)?.pointCloud;
    // 首帧加载时 fixModel 还没跑，参考帧的 transform 仍是 identity；此时必须用 POSE_MAT。
    const mat = fixApplied && refPc?.transform ? refPc.transform : POSE_MAT;
    try {
      e.pointCloud?.setTransform?.(Float32Array.from(mat));
    } catch { /* 不支持则保持原样 */ }
    fs.entries[i] = e;
    fs.loads.delete(i);
    return e;
  }).catch((err) => {
    fs.loads.delete(i);
    fs.failed.add(i);
    throw err;
  });
  fs.loads.set(i, p);
  frameLoadChain = p.catch(() => undefined);
  return p;
}

/** 后台预载：始终优先当前帧附近；播放推进时自动改追新位置。 */
async function pumpFrames(seq: FrameSeqState): Promise<void> {
  while (frameSeq === seq) {
    const idx = nearestFrame(seq);
    if (idx < 0) break;
    progress('download', 0.55 + 0.4 * seq.entries.filter(Boolean).length / seq.list.length,
      `逐帧预载 ${seq.entries.filter(Boolean).length + 1}/${seq.list.length}`);
    try {
      await loadFrame(idx);
      paintModeCPanel();
    } catch (e) {
      console.warn('[web4D] 帧加载失败', idx, e);
    }
  }
  if (frameSeq === seq) {
    // 自检/自愈：同一动作所有帧必须共用同一 model transform，否则播放时会出现
    // “第 1 帧正常、后面倒立/错位”。发现漂移就按首帧矩阵拉齐并告警。
    const loaded = seq.entries.filter(Boolean) as any[];
    const ref = loaded[0]?.pointCloud?.transform as Float32Array | undefined;
    if (ref) {
      let bad = 0;
      for (const e of loaded) {
        const m = e.pointCloud?.transform as Float32Array | undefined;
        if (!m) continue;
        const diff = Array.from(m).some((vv, i) => Math.abs(vv - ref[i]) > 1e-3);
        if (diff) {
          bad++;
          try { e.pointCloud.setTransform(Float32Array.from(ref)); } catch { /* ignore */ }
        }
      }
      if (bad) {
        const msg = `逐帧序列有 ${bad} 帧变换矩阵与首帧不一致，已自动拉齐（供应商应保证同一世界坐标/朝向）`;
        console.warn('[web4D]', msg);
        postToHost({ type: 'warn', message: msg });
      }
    }
    paintModeCPanel();
    paintFrameStatus();
  }
}

let stageHideTimer = 0;

/** 3D→4D 双阶段 HUD：首帧就是“3D 已就绪”，其余帧进度单独一条。 */
function paintStageHud() {
  const hud = document.getElementById('stageHud');
  const fs = frameSeq;
  if (!hud) return;
  if (!fs) { hud.hidden = true; return; }
  const total = fs.list.length;
  const loaded = fs.entries.filter(Boolean).length;
  const failed = fs.failed.size;
  const settled = loaded + failed;
  const done = settled >= total;
  const pct = total ? Math.round((settled / total) * 100) : 0;
  const q = (id: string) => document.getElementById(id);

  hud.hidden = false;
  hud.classList.remove('fading');
  const set = (id: string, text: string) => { const el = q(id); if (el) el.textContent = text; };
  set('stage3dInfo', `${viewerPointCount.toLocaleString()} 点 · 已就绪`);
  set('stage4dInfo', `${loaded}/${total} · ${pct}%${failed ? ` · ${failed} 帧失败` : ''}`);
  set('stageState', done ? (failed ? '4D 部分就绪' : '4D 已就绪') : '3D 就绪 · 4D 载入中');
  set('stageHint', done
    ? (failed ? '仍有失败帧，已保留上一帧；请让供应商补帧' : '4D 已就绪 · 自动播放')
    : '现在看到的是 3D 静帧；4D 预载完成后自动播放');
  const fill = q('stage4dFill') as HTMLElement | null;
  if (fill) fill.style.width = `${pct}%`;

  const spin = q('stage4dSpin');
  if (done) {
    hud.classList.add('complete');
    if (spin) { spin.className = 'stage-tick'; spin.textContent = '✓'; }
    if (!stageHideTimer) {
      stageHideTimer = window.setTimeout(() => {
        hud.classList.add('fading');
        window.setTimeout(() => { hud.hidden = true; }, 500);
      }, 2400);
    }
  } else {
    hud.classList.remove('complete');
    if (spin) { spin.className = 'stage-spin'; spin.textContent = ''; }
  }
}

function paintModeCPanel() {
  const fs = frameSeq;
  if (!fs) return;
  const badge = document.getElementById('backendBadge');
  if (badge) badge.textContent = 'WebGPU · 逐帧静态 3DGS';
  const note = document.getElementById('sourceNote');
  if (note) {
    note.replaceChildren();
    for (const line of [
      `逐帧静态 3DGS 序列：${fs.list.length} 帧，每帧一个完整 PLY`,
      `按 ${fs.fps}fps 时间轴切换；不拟合、不转码、不做 ONNX 推理`,
      '点数允许逐帧不同（Mode C）',
    ]) {
      const d = document.createElement('div');
      d.textContent = line;
      note.appendChild(d);
    }
  }
  const row = document.getElementById('assetSelectRow');
  if (row) row.style.display = 'none';
  const name = document.getElementById('assetName');
  if (name) name.textContent = `${(ASSET as any).name || 'sequence'} · sequence.json`;
  const cnt = document.getElementById('assetCount');
  if (cnt) {
    const pts = (fs.entries.filter(Boolean) as any[]).map((e) => e.pointCount || 0).filter(Boolean);
    const lo = pts.length ? Math.min(...pts) : 0;
    const hi = pts.length ? Math.max(...pts) : 0;
    cnt.textContent = lo && lo !== hi
      ? `${fs.list.length} 帧 · 每帧独立静态 3DGS（${lo.toLocaleString()}–${hi.toLocaleString()} 点）`
      : `${fs.list.length} 帧 · 每帧独立静态 3DGS（约 ${hi.toLocaleString()} 点）`;
  }
  const infer = document.getElementById('assetInfer');
  if (infer) infer.textContent = '无推理 · 时间轴切换整帧';
  let ch = (globalThis as { __web4dShChannels?: number }).__web4dShChannels;
  let deg = (globalThis as { __web4dShDeg?: number }).__web4dShDeg;
  const e0 = fs.entries.find(Boolean) as any;
  const pd = e0?.pointCloud?.shDeg;
  if (typeof deg !== 'number' && typeof pd === 'number') {
    deg = pd;
    if (!ch) ch = 3 * (pd + 1) ** 2;
  }
  if (!ch && e0?.colorChannels) ch = e0.colorChannels;
  const sh = document.getElementById('assetSh');
  if (sh && typeof deg === 'number') {
    sh.textContent = `deg${deg}（${ch ?? '?'}ch）`;
  }
  const src = document.getElementById('assetSource');
  if (src) src.textContent = '用户提交 · 逐帧静态 3DGS · 无 canonical 拟合';
  paintStageHud();
}

async function loadFrameSequence(url: string): Promise<void> {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`帧清单 HTTP ${res.status}`);
  const mf = await res.json() as {
    v?: number; duration?: number; fps?: number; case?: string;
    frames?: { t?: number; asset: string }[];
  };
  const list = (mf.frames || []).filter((f) => f && f.asset);
  if (list.length < 2) throw new Error('逐帧清单少于 2 帧');
  const base = new URL(url, location.href);
  const duration = Number(mf.duration) || (list.length - 1) / (Number(mf.fps) || 12);
  const fps = Number(mf.fps) || 12;
  (ASSET as any).duration = duration;
  (ASSET as any).name = mf.case || ASSET.name;
  (ASSET as any).autoOrbit = false;
  cycleSeconds = duration;
  const seq: FrameSeqState = {
    duration, fps, index: 0, list, base,
    entries: new Array(list.length).fill(null),
    loads: new Map(), failed: new Set(), target: 0,
  };
  frameSeq = seq;
  (window as any).__web4dFrameSeq = seq;
  // 首帧同步加载：先出画面、先 ready；其余帧不阻塞首屏，也不反复掀遮罩。
  progress('download', 0.3, '加载首帧');
  app.setLoadingUIEnabled?.(true);
  const first = await loadFrame(0);
  first.visible = true;
  viewerPointCount = first.pointCount || 0;
  paintModeCPanel();
  paintFrameStatus();
  progress('attach', 0.9, '首帧已就绪，后台预载其余帧');
  app.setLoadingUIEnabled?.(false);
  void pumpFrames(seq);
}

async function boot() {
  try {
    if (!navigator.gpu) {
      gpuFailed = true;
      el('noWebGPU').classList.remove('hidden');
      setStatus('当前浏览器不支持 WebGPU', true);
      bridge?.notifyError('E_NO_WEBGPU', '当前浏览器不支持 WebGPU（需要 Chrome/Edge 113+ 且 shader-f16）');
      return;
    }
    bindUI();
    setStatus('初始化 WebGPU …');
    progress('init', 0.05, '初始化 WebGPU');
    app = await waitForApp();

    setStatus(`加载 4DGS 资产（${ASSET.name}）…`);
    el('loadingOverlay').classList.remove('hidden');
    let native4dError = '';
    if (FRAMES_URL) {
      await loadFrameSequence(FRAMES_URL);
    } else {
    progress('download', 0.2, `加载 ${ASSET.name}`);
    // .4dgs 自有容器：单文件自带静态高斯（POS0/COV6/OPAC/SH0C）+ 原生 4D 运动学
    // （MOTN/MUT0/SGMT → toMotionBin 契约字节），无需 ONNX 推理。
    // fetch 一次、parse 两次（boot 校验取 motionBin + app 注册静态），19MB 秒级，可接受。
    const isContainer = MODEL_URL.toLowerCase().endsWith('.4dgs');
    let containerNative: { motionBin: Uint8Array; points: number } | null = null;
    if (isContainer) {
      progress('download', 0.35, `解析容器 ${ASSET.name}`);
      const buf = await (await fetch(MODEL_URL)).arrayBuffer();
      const loader = new FourDgsLoader();
      await loader.loadBuffer(buf, undefined, MODEL_URL);
      containerNative = loader.lastNative4D;
      await app.loadGaussian(new File([buf], 'model.4dgs'));
      progress('infer', 0.6, '容器静态高斯解析完成');
    } else {
      // 有 motion.bin → 原生 4D 路径：ONNX 只推理一次产出静态基准，
      // 运动学交给 GPU compute（之后每帧零推理）
      const staticOnly = !!ASSET.motion;
      await app.loadONNXModel(MODEL_URL, ASSET.name, staticOnly);
      progress('infer', 0.6, '静态基准推理完成');
    }
    // 原生 4D 挂载失败不该把整个播放器判死刑：静态基准已经能出图，
    // 降级为「只读静态」并在状态栏说明，而不是弹致命错误框。
    if (isContainer ? !!containerNative : !!ASSET.motion) {
      try {
        progress('attach', 0.8, '挂载 4D 运动学');
        await attachNative4D(isContainer ? containerNative! : ASSET.motion!);
      } catch (e) {
        native4dError = e instanceof Error ? e.message : String(e);
        console.error('[web4D]', native4dError);
        postToHost({ type: 'warn', message: native4dError });
      }
    }
    }
    applyOrFitCamera();
    // 模型注册到 renderer/modelManager 的时刻不完全确定：加载后连打几次，覆盖晚注册
    fixModelRetry();
    setTimeout(applyOrFitCamera, 60);
    setTimeout(applyOrFitCamera, 600);
    el('loadingOverlay').classList.add('hidden');

    const model = app.getModels?.()?.[0];
    if (!frameSeq) viewerPointCount = model?.pointCount ?? 0;
    // 实时 SH 阶数：由 DynamicPointCloud 从实际张量通道数推导（48→deg3 / 27→deg2）。
    // 注册时机不固定，连打几次覆盖晚注册；读不到就显示 "–"，绝不写死。
    const paintShDeg = () => {
      const deg = (globalThis as { __web4dShDeg?: number }).__web4dShDeg;
      const ch = (globalThis as { __web4dShChannels?: number }).__web4dShChannels;
      const b = document.getElementById('shDeg');
      if (b && typeof deg === 'number') b.textContent = `deg${deg}（${ch}ch）`;
      if (frameSeq && typeof deg === 'number') {
        const sh = document.getElementById('assetSh');
        if (sh) sh.textContent = `deg${deg}（${ch}ch）`;
      }
    };
    paintShDeg();
    setTimeout(paintShDeg, 300);
    setTimeout(paintShDeg, 1500);
    setStatus(
      native4dError
        ? `就绪（静态基准）· 原生 4D 未挂载：${native4dError}`
        : frameSeq
          ? frameStatus()
          : `就绪 · ${viewerPointCount} 个高斯基元 · 拖时间轴 / 左键拖拽视角 / 双击对准`,
      !!native4dError
    );
    applyTime(0);
    viewerReady = true; // 必须先于 ready 事件：宿主拿到 ready 就该能 seek
    (window as any).__web4dReady = true;
    // 分段流式：首段已由上面的常规路径加载，这里只接管后续段的预取/接力
    if (SEQ_URL && native4dPC) void initSequence();
    // 把当前真实在用的变换矩阵打到控制台：倒立排查时这行就是证据
    dumpTransforms();
    (window as any).__web4dDumpTransforms = dumpTransforms;
    (window as any).__web4dSetPreset = setRotPreset;
    window.addEventListener('dblclick', onCanvasDoubleClick, { passive: false });
    (window as any).__web4dCameraState = () => {
      const cm = app?.getCameraManager?.();
      const cam = cm?.getCamera?.();
      const ctl: any = cm?.getController?.();
      return cam ? {
        position: Array.from(cam.positionV),
        center: ctl?.center ? Array.from(ctl.center) : null,
        distance: ctl?.center ? Math.hypot(cam.positionV[0] - ctl.center[0], cam.positionV[1] - ctl.center[1], cam.positionV[2] - ctl.center[2]) : null,
      } : null;
    };
    (window as any).__web4dCapture = (scale = 1) => captureCanvas(scale);
    if (EMBED) {
      // 内嵌模式默认禁用本地时间循环：时间由宿主每帧下发，避免双时钟打架。
      // 作品墙 iframe 无宿主 → selfplay=1 自己跑时间，否则真形变资产会静止在 t=0。
      setPlaying(SELF_PLAY);
      progress('done', 1, '就绪');
      const info = assetInfo();
      if (info) postToHost({ type: 'ready', asset: info, pointCount: viewerPointCount });
      if (SELF_ORBIT && orbitEnabled) {
        orbitRafId = requestAnimationFrame(orbitLoop);   // 作品墙自驱动视角
      }
    } else {
      setPlaying(true);
      orbitRafId = requestAnimationFrame(orbitLoop);   // 独立窗口：自动环绕展示整圈
      window.addEventListener('pointerdown', onCanvasPointerDown, { passive: true });
      window.addEventListener('pointerup', releaseAutoOrbit, { passive: true });
      window.addEventListener('pointercancel', releaseAutoOrbit, { passive: true });
      window.addEventListener('wheel', onCanvasWheel, { passive: true });
    }
  } catch (err) {
    el('loadingOverlay').classList.add('hidden');
    const msg = err instanceof Error ? err.message : String(err);
    setStatus(`加载失败：${msg}`, true);
    el('errorMessage').textContent = msg;
    el('errorModal').classList.remove('hidden');
    // 资产 404 / CORS / 解析失败都归到 fetch：宿主能做的都是「换 URL 或修 CORS」，重试没意义
    const code: ErrorCode = gpuFailed || /WebGPU|adapter|device/i.test(msg) ? 'E_NO_WEBGPU' : 'E_ASSET_FETCH';
    bridge?.notifyError(code, msg);
  }
}


boot();
