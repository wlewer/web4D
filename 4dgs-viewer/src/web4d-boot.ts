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

import { createBridge, type Bridge } from './embed/bridge';
import {
  PROTOCOL_VERSION,
  clampView,
  normalizeTime,
  type AssetInfo,
  type Capabilities,
  type ErrorCode,
  type RotationPreset,
} from './embed/protocol';

/** 播放器构建版本，上报给宿主做能力报表（改协议/上线时记得动它） */
const VIEWER_BUILD = '0.9.7';

// 两套可切换资产：程序化合成（验证用）/ 4DV 真实重建资产（解码后转码）
// duration：该资产真实时间轴秒数（对齐原厂 settings.json 的 animTracks.duration）。
// 时间轴按 duration 走，否则 34s 的火箭被 4s 循环压成 8.5 倍速，看起来"只有一秒"。
const ASSETS: Record<string, {
  url: string; name: string; count: string; source: string;
  duration: number; autoOrbit: boolean;
  /** 原生 4D：配套 motion.bin。有它即走 GPU compute 求值，ONNX 只推理一次取静态基准 */
  motion?: string;
}> = {
  proc: {
    url: '/models/web4d-4dgs.onnx',
    name: 'web4d-4dgs.onnx',
    count: '24,000 个时空高斯基元',
    source: 'Visionary (Apache-2.0) · 程序化合成',
    duration: 8, autoOrbit: true,
  },
  real: {
    url: '/models/real4dgs-wedding.onnx',
    name: 'real4dgs-wedding.onnx',
    count: '120,000 个真实高斯基元（主体聚焦采样）',
    source: '4DV .c.ply 解码转码 · σ² 下界钳制 2.0 · 仅本机验证',
    duration: 11, autoOrbit: true,
  },
  strict: {
    url: '/models/real4dgs-wedding-strict.onnx',
    name: 'real4dgs-wedding-strict.onnx',
    count: '120,000 个真实高斯基元（原厂时间窗）',
    source: '4DV .c.ply 解码转码 · 严格 σT² 时间窗 · 仅本机验证',
    duration: 11, autoOrbit: true,
  },
  hq: {
    url: '/models/real4dgs-wedding-hq.onnx',
    name: 'real4dgs-wedding-hq.onnx',
    count: '400,000 个真实高斯基元（去降级·全量运动+真实时间门控）',
    source: '4DV .c.ply 解码转码 · 去运动钳制/σ²钳制/尺度过滤 · 仅本机验证',
    duration: 11, autoOrbit: true,
  },
  rocket: {
    url: '/models/real4dgs-rocket-hq.onnx',
    name: 'real4dgs-rocket-hq.onnx',
    count: '800,000 个真实高斯基元（7 段聚合·官方 34s 相机动画）',
    source: '4DV .c.ply 解码转码 · 原厂取景 center(0,40,0)/视野 112 单位 · 仅本机验证',
    duration: 34, autoOrbit: true,
  },
  // ---- 原生 4D（GPU compute 求值，不逐帧推理）----
  wedding4d: {
    url: '/models/native4d-wedding.onnx',
    motion: '/models/native4d-wedding.motion.bin',
    name: 'native4d-wedding',
    count: '400,000 个高斯基元 · 原生 4D 求值',
    source: '4DV .c.ply → pos0 静态基准 + motion.bin 运动学；pos(t)/门控由 compute shader 求值',
    duration: 11, autoOrbit: true,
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
    return {
      key: 'host',
      url: injected,
      motion,
      name: q.get('name') || injected.split('/').pop() || 'asset',
      count: motion ? '宿主注入资产 · 原生 4D GPU 求值' : '宿主注入资产 · 静态基准',
      source: `宿主注入 · ${host}`,
      duration,
      autoOrbit: q.get('orbit') === '0' ? false : true,
    };
  }

  const key = q.get('model') || 'proc';
  const hit = ASSETS[key] ?? ASSETS.proc;
  return { ...hit, key: ASSETS[key] ? key : 'proc' };
}

const ASSET = resolveAsset();
const assetKey = ASSET.key;
const MODEL_URL = ASSET.url;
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
  for (const pc of pcs) pc.setTransform(Float32Array.from(FIX.mat));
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

  for (const pc of pcs) pc.setTransform(Float32Array.from(table.mat));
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
const CYCLE_SECONDS = ASSET.duration || 4;

// 宿主内嵌模式：宿主用 iframe 加载 `?embed=1&asset=…`，
// 由宿主提供 (view,time)；独立窗口模式（无 embed 参数）行为完全不变。
const EMBED = new URLSearchParams(location.search).get('embed') === '1';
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

let app: any = null;
/** 原生 4D 的 pointCloud：有值表示时间由 GPU 求值，applyTime 直接写 uniform */
let native4dPC: any = null;
let playing = false;
let t = 0;
let lastTs = 0;
let rafId = 0;

function applyTime(next: number) {
  t = ((next % 1) + 1) % 1;
  slider.value = t.toFixed(3);
  timeValue.textContent = t.toFixed(3);
  // 原生 4D 路径不走 ONNX 时间（否则每帧触发一次推理，正是要消灭的开销）
  if (app && !ASSET.motion) app.setDynamicAnimationTime(t);
  // 原生 4D 路径：把归一化时间换算成资产时域秒数，写进 Time4D uniform。
  // 这一步就是「seek」的全部成本 —— 16 字节，零重传，下一帧即生效。
  if (native4dPC) native4dPC.setTime4D(t * ASSET.duration);
}

function loop(ts: number) {
  if (!playing) return;
  if (lastTs) {
    const speed = Number(speedSelect.value) || 1;
    applyTime(t + ((ts - lastTs) / 1000) * speed / CYCLE_SECONDS);
  }
  lastTs = ts;
  rafId = requestAnimationFrame(loop);
}

function setPlaying(next: boolean) {
  playing = next;
  lastTs = 0;
  playBtn.textContent = playing ? '⏸ 暂停' : '▶ 播放';
  if (playing) {
    rafId = requestAnimationFrame(loop);
  } else {
    cancelAnimationFrame(rafId);
  }
}

function applyCamera() {
  // App 的 setupCameraForFirstModel 会异步按点云 bbox 把相机放到「贴脸」位置，
  // 且会替换 camera 对象；因此在加载后多次重设，覆盖它的默认机位。
  app?.getCameraManager?.()?.setCameraPosition?.(DEFAULT_CAMERA);
  orbitYawInited = false;   // 重置机位后重新按当前位置推导 yaw，避免跳变
}

// ---- 自动环绕 -------------------------------------------------------------
// 对应原厂 settings.json 的 animTracks.cameraAnim（rocket 34s 绕 target 转一圈）。
// 4DGS 是「静态场景 + 相机运动」时（如 4DV rocket），只给固定机位会让用户以为模型
// 不完整/倒立；自动环绕把整圈都展示出来。用户拖拽/滚轮时让位 3.5s，避免抢控制权。
let orbitYaw = 0;
let orbitYawInited = false;
let orbitPausedUntil = 0;
let orbitRafId = 0;
let orbitLastTs = 0;
let orbitEnabled = ASSET.autoOrbit;

function autoOrbitStep(dtMs: number) {
  // 内嵌模式视角由宿主 (view,time) 驱动，不能两边抢相机
  if (EMBED || !orbitEnabled) return;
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
  orbitYaw += (dtMs / 1000) * ((Math.PI * 2) / CYCLE_SECONDS);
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

function pauseAutoOrbit() {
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
async function captureCanvas(scale: number): Promise<{ dataUrl: string; width: number; height: number }> {
  const src = document.getElementById('canvas') as HTMLCanvasElement | null;
  if (!src || !src.width || !src.height) {
    throw Object.assign(new Error('画布尚未创建'), { code: 'E_UNSUPPORTED' as ErrorCode });
  }
  const bmp = await new Promise<ImageBitmap>((resolve, reject) => {
    requestAnimationFrame(() => {
      createImageBitmap(src).then(resolve, reject);
    });
  });
  const w = Math.max(1, Math.round(bmp.width * (Number.isFinite(scale) ? scale : 1)));
  const h = Math.max(1, Math.round(bmp.height * (Number.isFinite(scale) ? scale : 1)));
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
        applyCamera();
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
          formats: ['4dgs', 'onnx', 'ftgs.ply', 'ply', 'spz', 'splat', 'sog'],
          rotation: true,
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
  el('assetSource').textContent = ASSET.source;

  slider.addEventListener('input', () => {
    if (playing) setPlaying(false);
    applyTime(Number(slider.value));
  });

  playBtn.addEventListener('click', () => setPlaying(!playing));

  speedSelect.addEventListener('change', () => {
    lastTs = 0;
    setStatus(`播放速度 ${speedSelect.value}×`);
  });

  el('resetViewBtn').addEventListener('click', () => {
    applyCamera();
    setStatus('视角已重置');
  });

  const orbitBtn = el('orbitBtn');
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
async function attachNative4D(motionUrl: string): Promise<void> {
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

  const res = await fetch(motionUrl);
  if (!res.ok) throw new Error(`motion.bin 加载失败：HTTP ${res.status}`);
  const raw = await res.arrayBuffer();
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
    progress('download', 0.2, `加载 ${ASSET.name}`);
    // 有 motion.bin → 原生 4D 路径：ONNX 只推理一次产出静态基准，
    // 运动学交给 GPU compute（之后每帧零推理）
    const staticOnly = !!ASSET.motion;
    await app.loadONNXModel(MODEL_URL, ASSET.name, staticOnly);
    progress('infer', 0.6, '静态基准推理完成');
    // 原生 4D 挂载失败不该把整个播放器判死刑：静态基准已经能出图，
    // 降级为「只读静态」并在状态栏说明，而不是弹致命错误框。
    let native4dError = '';
    if (ASSET.motion) {
      try {
        progress('attach', 0.8, '挂载 4D 运动学');
        await attachNative4D(ASSET.motion);
      } catch (e) {
        native4dError = e instanceof Error ? e.message : String(e);
        console.error('[web4D]', native4dError);
        postToHost({ type: 'warn', message: native4dError });
      }
    }
    applyCamera();
    // 模型注册到 renderer/modelManager 的时刻不完全确定：加载后连打几次，覆盖晚注册
    fixModelRetry();
    setTimeout(applyCamera, 60);
    setTimeout(applyCamera, 600);
    el('loadingOverlay').classList.add('hidden');

    const model = app.getModels?.()?.[0];
    viewerPointCount = model?.pointCount ?? 0;
    setStatus(
      native4dError
        ? `就绪（静态基准）· 原生 4D 未挂载：${native4dError}`
        : `就绪 · ${viewerPointCount} 个高斯基元 · 拖时间轴 / 左键拖拽视角`,
      !!native4dError
    );
    applyTime(0);
    viewerReady = true; // 必须先于 ready 事件：宿主拿到 ready 就该能 seek
    // 把当前真实在用的变换矩阵打到控制台：倒立排查时这行就是证据
    dumpTransforms();
    (window as any).__web4dDumpTransforms = dumpTransforms;
    (window as any).__web4dSetPreset = setRotPreset;
    if (EMBED) {
      // 内嵌模式禁用本地时间循环：时间由宿主每帧下发，避免双时钟互相打架
      setPlaying(false);
      progress('done', 1, '就绪');
      const info = assetInfo();
      if (info) postToHost({ type: 'ready', asset: info, pointCount: viewerPointCount });
    } else {
      setPlaying(true);
      orbitRafId = requestAnimationFrame(orbitLoop);   // 独立窗口：自动环绕展示整圈
      window.addEventListener('pointerdown', pauseAutoOrbit, { passive: true });
      window.addEventListener('wheel', pauseAutoOrbit, { passive: true });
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
