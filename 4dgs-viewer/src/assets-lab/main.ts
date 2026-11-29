/**
 * 本地合规资产实验室（Assets Lab）
 *
 * 定位：给 `public/models/compliant/` 下 15 个 Khronos 官方 GLB 做离线调用/测试/研发。
 * 零入侵：本页是独立 Vite 入口，不 import App / RenderLoop / GaussianRenderer，
 *         不争 WebGPU device，不新增端口，不改动 4DGS 主渲染路径。
 *
 * 为什么独立页面而不是接进主画布：
 *   App 的 RenderLoop.renderFrame() 把 visibleModels 的 pointCloud 强转 PointCloud
 *   交给 GaussianRenderer.prepareMulti()（render-loop.ts:185-190）。GLB 是 Three.js
 *   Object3D，塞进 ModelManager 会在高斯 pass 里被当成点云读，必然崩溃/黑屏。
 *   因此这里用 Three.WebGLRenderer + 独立 canvas，主渲染器一行不动。
 *
 * v0.9.22：海报网格（本机实拍 480×360 PNG）、当前模型徽标、页签化「引擎与标准」、
 *          单张海报拍照。所有图片同源 /models/compliant/posters/，运行时零外网。
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
// 只为验证「GLTFLoaderAdapter 不再丢 animations」这一底层修复；不参与场景渲染。
import { GLTFLoaderAdapter } from '../io/threejs_adapters';

interface ManifestAsset {
  file: string;
  name: string;
  category: string;
  purpose: string;
  spdx: string[];
  credit: string;
  attribution_required: boolean;
  status?: string;
  bytes: number;
  complete?: boolean;
  animations: string[];
  meshes: number;
  materials: number;
  images_embedded: number;
  extensions_required: string[];
  extensions_used: string[];
  scenes: number;
  generator: string;
  /** 本机实拍海报的相对路径；为空表示该资产尚未拍摄 */
  poster?: string | null;
}

interface Manifest {
  generated_at: string;
  source_repository: string;
  offline_guarantee: string;
  poster_policy?: { generator: string; renderer: string; size: number[]; attached: number };
  category_count: number;
  categories: Record<string, { purpose: string; assets: string[] }>;
  assets: ManifestAsset[];
}

const $ = <T extends HTMLElement = HTMLElement>(id: string): T =>
  document.getElementById(id) as T;

const stage = $('stage');
const canvas = $('cv') as HTMLCanvasElement;
const listEl = $('list');
const infoBody = $('infoBody');
const controlsEl = $('controls');
const stateEl = $('state');
const filterInput = $('filterInput') as HTMLInputElement;
const filterStats = $('filterStats');
const clipSel = $('clipSel') as HTMLSelectElement;
const playBtn = $('playBtn') as HTMLButtonElement;
const progress = $('progress') as HTMLInputElement;
const timeLabel = $('timeLabel');
const spinChk = $('spinChk') as HTMLInputElement;
const offlineBadge = $('offlineBadge');
const countBadge = $('countBadge');
const currentBadge = $('currentBadge');
const panelAssets = $('panelAssets');
const panelEngine = $('panelEngine');
const tabAssets = $('tabAssets') as HTMLButtonElement;
const tabEngine = $('tabEngine') as HTMLButtonElement;
const tabFormat = $('tabFormat') as HTMLButtonElement;
const panelFormat = $('panelFormat');
const tabWall = $('tabWall') as HTMLButtonElement;
const panelWall = $('panelWall');
const wallGrid = $('wallGrid');
const wallHero = $('wallHero');
const wallFrame = $('wallFrame') as HTMLIFrameElement;
const wallTitle = $('wallTitle');
const wallCard = $('wallCard');
const railList = $('railList');
const railUp = $('railUp') as HTMLButtonElement;
const railDown = $('railDown') as HTMLButtonElement;
const snapBtn = $('snapBtn') as HTMLButtonElement;
const snapHint = $('snapHint');

const esc = (s: unknown): string => String(s ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[c]);

// 资源基址按当前页面 URL 推导，不硬编码端口/前缀：
//   /engine/assets-lab.html（:5180 单入口） -> /engine/models/compliant/
//   /assets-lab.html（引擎独立根）          -> /models/compliant/
// 两种部署都正确；写死 '/models/...' 会在单入口下落到宿主 SPA fallback 拿到 HTML。
const POSTER_BASE = new URL('models/compliant/', window.location.href).pathname;

// ---------------------------------------------------------------- 离线自检
const externalHosts: string[] = [];
const networkEntries: string[] = [];
const ownOrigin = location.origin;
try {
  const po = new PerformanceObserver((entries) => {
    for (const e of entries.getEntries()) {
      const url = (e as PerformanceResourceTiming).name;
      if (url.startsWith('data:') || url.startsWith('blob:')) continue;
      networkEntries.push(url);
      try {
        const origin = new URL(url, location.href).origin;
        if (origin && origin !== ownOrigin) externalHosts.push(origin);
      } catch { /* 相对/畸形 URL 忽略 */ }
    }
  });
  po.observe({ type: 'resource', buffered: true });
} catch { /* 老浏览器无 PerformanceObserver，交给探针用 networkEntries 兜底 */ }

function refreshOfflineBadge(): void {
  const n = externalHosts.length;
  offlineBadge.textContent = n === 0 ? '外网请求 0 · 断网可用' : `外网请求 ${n} · 违规`;
  offlineBadge.className = 'badge ' + (n === 0 ? 'ok' : 'bad');
}

// ---------------------------------------------------------------- Three 场景
// preserveDrawingBuffer：让「拍摄当前视角海报」能直接从 canvas 取到像素，
// 否则 toDataURL() 在默认 WebGL 配置下会拿到空白（阴性对照见 probe V13）。
const renderer = new THREE.WebGLRenderer({
  canvas, antialias: true, alpha: false, preserveDrawingBuffer: true,
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setClearColor(0x0d0f16, 1);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0d0f16);
scene.add(new THREE.AmbientLight(0xffffff, 1.6));
const keyLight = new THREE.DirectionalLight(0xffffff, 2.4);
keyLight.position.set(4, 7, 5);
scene.add(keyLight);
const fillLight = new THREE.DirectionalLight(0x8aa8ff, 1.0);
fillLight.position.set(-5, 2, -4);
scene.add(fillLight);

const camera = new THREE.PerspectiveCamera(45, 1, 0.001, 10000);
camera.position.set(0, 1, 4);
const orbit = new OrbitControls(camera, canvas);
orbit.enableDamping = true;
orbit.dampingFactor = 0.08;
orbit.autoRotateSpeed = 1.1;

const gltfLoader = new GLTFLoader();
const clock = new THREE.Clock();

interface LabState {
  manifest: Manifest | null;
  current: ManifestAsset | null;
  root: THREE.Object3D | null;
  clips: THREE.AnimationClip[];
  mixer: THREE.AnimationMixer | null;
  actions: THREE.AnimationAction[];
  activeClip: number;
  playing: boolean;
  loadError: string | null;
}

const state: LabState = {
  manifest: null, current: null, root: null, clips: [], mixer: null,
  actions: [], activeClip: 0, playing: false, loadError: null,
};

type TabKey = 'assets' | 'engine' | 'format' | 'wall';
let currentTab: TabKey = 'assets';

/**
 * 作品墙条目（页签④）——复刻 web3D Gallery 的「卡片网格 → 点开全屏 → 右侧 rail」。
 *
 * 关键纪律：kind 必须与 kindOfAsset() 同一套口径（4DGS / 静态3DGS / 网格动画·非高斯 / 静态网格·非高斯），
 * 不许在这里另写判断——用户明确要求「真 4D 标 4DGS，静态 3D 标格式文件」。
 * 4D 案例走主渲染器 iframe（?embed=1 隐藏其 UI），网格类走本页独立 WebGL 画布的预览图；
 * 两者不混用：GLB 不进主画布是架构决策（render-loop.ts:185-208）。
 */
type WallItem = {
  id: string;
  name: string;
  kind: AssetKind;
  /** 4DGS 无实拍海报：留空，卡片用类型色块 + 文字占位（不造假图）；GLB 用真实海报 */
  poster: string;
  url: string;
  meta: string;
  /** 真 4DGS 案例走 iframe；GLB 只在卡片展示缩略图（点击跳实验室页签①） */
  embed: boolean;
  /** 4DV 官方音频（原声，非逐帧同步音轨）；无音频的案例留空 */
  audio?: string;
};

type RealCase = {
  case: string;
  slug: string;
  onnx: string | null;
  duration: number;
  poster: string;
  segments: number;
  meta: { N?: number; sh?: { deg?: number; coeffs?: number } | null } | null;
};
let realCases: RealCase[] = [];
/** 从资产库 API 拉已转码的真实 4DGS。失败（离线/后端未起）时保留空表，页面照常可用。 */
async function loadRealCases(): Promise<void> {
  try {
    const res = await fetch('/api/v1/real4dgs/cases', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const d = await res.json() as { items?: RealCase[] };
    realCases = (d.items ?? []).filter((x) => !!x.onnx);
    console.log(`[AssetsLab] real4dgs cases: ${realCases.length}`);
  } catch (e) {
    realCases = [];
    console.warn('[AssetsLab] real4dgs cases unavailable', e);
  }
}

// Visionary 官方素材清单（public/models/visionary/assets.json）：
// 新增 4DGS / Neural Avatar 只改 JSON + 放 .onnx/.png，不再改代码。
type VisAsset = { slug: string; label: string; kind?: string; duration?: number; points?: string; source?: string; poster?: string; fix?: string };
let visionaryAssets: VisAsset[] = [];
async function loadVisionaryAssets(): Promise<void> {
  try {
    const res = await fetch('/engine/models/visionary/assets.json', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const d = await res.json() as { items?: VisAsset[] };
    visionaryAssets = (d.items ?? []).filter((x) => !!x.slug);
    console.log(`[AssetsLab] visionary assets: ${visionaryAssets.length}`);
  } catch (e) {
    visionaryAssets = [];
    console.warn('[AssetsLab] visionary assets unavailable', e);
  }
}



function buildWallItems(): WallItem[] {
  // 12 个官方案例统一从资产库 API 动态生成：官方海报 + 自研引擎 ?asset= 直载。
  // 不再手写 4 条 + 7 条无海报占位；清单里有数据的都完整展示。
  const audioByCase: Record<string, string> = {
    wedding: '/dv/4dgs/demo/wedding/wedding.wav',
    rocket: '/dv/4dgs/demo/rocket/rocket_35s_audio.wav',
    timtalk: '/dv/4dgs/demo/tim_talking/tim_talking_audio.wav',
    new_jazz: '/dv/4dgs/demo/new_jazz/new_jazz_audio.wav',
    dance_color: '/dv/4dgs/demo/dance_color/dance_color_audio_new.wav',
    jazz: '/dv/4dgs/demo/jazz/jazz_audio.wav',
    timtalk_t1: '/dv/4dgs/demo/timtalk_t1/tim_talking_audio_vavs.wav',
  };
  const real: WallItem[] = realCases.map((c) => {
    const poster = !c.poster ? '' : (c.poster.startsWith('/4dgs/') ? '/dv' + c.poster : c.poster);
    const deg = c.meta?.sh?.deg;
    const audio = audioByCase[c.case] || '';
    const q = new URLSearchParams({
      asset: `/engine/models/${c.onnx}`,
      duration: String(c.duration || 8),
      orbit: c.case === 'rocket' ? '1' : '0',
      name: c.case,
      embed: '1',
      selfplay: '1',
    });
    if (audio) q.set('audio', audio);
    const seg = c.segments > 1 ? ` · 首段 1/${c.segments}` : '';
    return {
      id: `real-${c.slug}`,
      name: c.case,
      kind: {
        short: '4DGS · 真高斯', cls: 'g4d', isGaussian: true, is4D: true,
        long: `4DV 官方采集逐点解码：pos/motion/μt/σT${deg ? ` + deg${deg} SH` : '（源无高阶 SH）'} · 自研 WebGPU 引擎`,
      },
      poster,
      url: `index.html?${q.toString()}`,
      meta: `${c.meta?.N?.toLocaleString?.() ?? '?'} 点 · ${deg ? `deg${deg} SH` : 'DC'} · ${(c.duration || 0).toFixed(1)}s${seg} · 自研 WebGPU 渲染`,
      embed: true,
      audio: '',
    };
  });

  const meshes: WallItem[] = (state.manifest?.assets || []).map((a) => ({
    id: 'g-' + a.name,
    name: a.name,
    kind: kindOfAsset(a),
    poster: a.poster || '',
    url: 'assets-lab.html',
    meta: `${a.category} · ${(a.bytes / 1048576).toFixed(1)} MiB · ${(a.animations || []).length} clip · Three.js WebGL`,
    embed: false,
  }));
  // Visionary 官方示例 4DGS（Google Drive 资产包，D-NeRF 场景）：ONNX 契约与自研引擎一致，
  // 本地下载后直接 ?asset= 播放；海报是本机真机截图（不拿别的图冒充）。
  const visList = visionaryAssets.length ? visionaryAssets : [
    { slug: 'mutant', label: 'Mutant（D-NeRF）', kind: '4dgs', duration: 10, points: '400 万缓冲' },
    { slug: 'hellwarrior', label: 'Hellwarrior（D-NeRF）', kind: '4dgs', duration: 10, points: '400 万缓冲' },
    { slug: 'trex', label: 'T-Rex（D-NeRF）', kind: '4dgs', duration: 10, points: '400 万缓冲' },
  ] as VisAsset[];
  const visionary: WallItem[] = visList.map(({ slug, label, kind, duration, points, fix }) => ({
    id: `vis-${slug}`,
    name: `Visionary · ${label}`,
    kind: kind === 'avatar'
      ? { short: '3D 动态 · 骨骼高斯', cls: 'g3d', isGaussian: true, is4D: true,
          long: 'Visionary 官方 Neural Avatar ONNX（time → 高斯生成契约，逐帧推理）· 自研 WebGPU 引擎' }
      : { short: '4DGS · 真高斯', cls: 'g4d', isGaussian: true, is4D: true,
          long: 'Visionary 官方 4DGS ONNX（time → 高斯生成契约，逐帧推理）· 自研 WebGPU 引擎' },
    poster: `/engine/models/visionary/${slug}.png`,
    url: `index.html?asset=${encodeURIComponent(`/engine/models/visionary/${slug}.onnx`)}&duration=${duration || 10}&orbit=0&name=${slug}&embed=1&selfplay=1&count=${encodeURIComponent(`${points || 'ONNX'} · Visionary 官方`)}&sh=${encodeURIComponent('deg3 · 48ch')}${fix ? `&fix=${fix}` : ''}`,
    meta: `ONNX · ${points || '官方资产'} · ${kind === 'avatar' ? 'Neural Avatar' : 'D-NeRF 场景'} · 逐帧 time 推理 · 自研 WebGPU 渲染`,
    embed: true,
    audio: '',
  } as WallItem));

  // 真实 4DGS（4DV + Visionary）→ GLB 网格；无海报的内部验证卡不进作品墙。
  return [...real, ...visionary, ...meshes];
}

/**
 * 资产类型标识（唯一真源）：防止把 glTF 骨骼动画误当 4D 高斯。
 *
 * 用户问「分不清到底是 4D 高斯还是 3D 高斯」——根因是界面只写了
 * 「动画 1 clip」，没写它**根本不是高斯**。这里按硬规则分类：
 *   - 4DGS：主画布 ONNX / .4dgs 容器，带运动学 + 时间门控（本实验室没有，标注在主渲染器）
 *   - 3DGS：静态高斯（gaussian-native 类别，8 点样本）
 *   - 网格动画 / 静态网格：全部 glTF，非高斯（本实验室 15 个 GLB）
 * 返回 short/long/cls 三件套，卡片、徽标、信息面板共用，禁止各处另写判断。
 */
type AssetKind = {
  short: string;
  long: string;
  cls: 'g4d' | 'g3d' | 'mesh' | 'mesh-anim';
  isGaussian: boolean;
  is4D: boolean;
};

function kindOfAsset(a: ManifestAsset): AssetKind {
  if (a.category === 'gaussian-native') {
    return {
      short: '静态 3DGS', cls: 'g3d', isGaussian: true, is4D: false,
      long: '静态 3D 高斯样本 · 无运动学 / 无时间门控，不是 4DGS',
    };
  }
  if (a.category === 'skeletal-animation' || a.category === 'morph-target'
      || a.category === 'animation-clip' || (a.animations?.length ?? 0) > 0) {
    return {
      short: '网格动画 · 非高斯', cls: 'mesh-anim', isGaussian: false, is4D: false,
      long: 'glTF 2.0 网格骨骼 / morph 动画 · Three.js WebGL 渲染，既不是 3DGS 也不是 4DGS',
    };
  }
  return {
    short: '静态网格 · 非高斯', cls: 'mesh', isGaussian: false, is4D: false,
    long: 'glTF 2.0 静态网格 · Three.js WebGL 渲染，既不是 3DGS 也不是 4DGS',
  };
}

function resize(): void {
  const w = stage.clientWidth, h = stage.clientHeight;
  if (!w || !h) return;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(stage);
resize();

function disposeCurrent(): void {
  if (state.mixer) { state.mixer.stopAllAction(); state.mixer.uncacheRoot(state.root as THREE.Object3D); }
  if (state.root) {
    scene.remove(state.root);
    state.root.traverse((o: any) => {
      if (o.isMesh) {
        o.geometry?.dispose?.();
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        mats.forEach((m: any) => m?.dispose?.());
      }
    });
  }
  state.root = null; state.mixer = null; state.actions = []; state.clips = [];
  state.activeClip = 0; state.playing = false;
}

function fitCamera(obj: THREE.Object3D): void {
  const box = new THREE.Box3().setFromObject(obj);
  const sphere = box.getBoundingSphere(new THREE.Sphere());
  const finite = Number.isFinite(sphere.radius) && sphere.radius > 0;
  const radius = finite ? sphere.radius : 1;
  const center = finite && Number.isFinite(sphere.center.x) ? sphere.center : new THREE.Vector3();
  const dist = (radius / Math.sin((camera.fov * Math.PI / 180) / 2)) * 1.35;
  camera.near = Math.max(radius / 1000, 1e-5);
  camera.far = Math.max(radius * 100, 100);
  camera.position.set(center.x + dist * 0.55, center.y + dist * 0.35, center.z + dist * 0.78);
  camera.updateProjectionMatrix();
  orbit.target.copy(center);
  orbit.minDistance = radius * 0.05;
  orbit.maxDistance = radius * 30;
  orbit.update();
}

function setStatus(text: string, isError = false): void {
  stateEl.textContent = text;
  stateEl.className = isError ? 'err' : '';
}

/** 预览界面一眼看清「当前是哪个模型」——用户明确要求，别只放在底部信息面板 */
function updateCurrentBadge(a: ManifestAsset | null, err?: string): void {
  if (!a) {
    currentBadge.innerHTML = err
      ? `加载失败 · <b>${esc(err)}</b><span class="sub">从左侧海报网格换一个资产试试</span>`
      : '尚未选择模型 · 从左侧海报网格点一个';
    return;
  }
  const lic = a.attribution_required ? 'CC-BY-4.0 · 需署名' : 'CC0-1.0 · 无需署名';
  const kind = kindOfAsset(a);
  currentBadge.innerHTML = `<span class="kind-tag ${kind.cls}">${esc(kind.short)}</span>当前模型 · <b>${esc(a.name)}</b>
    <span class="sub">${esc(kind.long)} · ${lic} · ${a.meshes} mesh · ${(a.animations || []).length} clip</span>`;
}

function renderInfo(a: ManifestAsset): void {
  const tags: string[] = [];
  if (a.animations?.length) tags.push(`<span class="tag">动画 ${a.animations.length} clip</span>`);
  (a.extensions_required || []).forEach(e => tags.push(`<span class="tag warn">${esc(e)}</span>`));
  (a.extensions_used || []).filter(e => !(a.extensions_required || []).includes(e))
    .forEach(e => tags.push(`<span class="tag">${esc(e)}</span>`));
  if (!tags.length) tags.push('<span class="tag">核心 glTF 2.0</span>');

  const credit = a.attribution_required
    ? `<div class="credit">需署名（CC-BY）· ${esc(a.credit)}</div>`
    : `<div class="credit none">无需署名（CC0）· ${esc(a.credit)}</div>`;

  const kind = kindOfAsset(a);
  infoBody.innerHTML = `
    <h2>${esc(a.name)} <span style="font-size:10px;color:var(--muted);font-weight:400">${esc(a.file)}</span></h2>
    <div class="row">
      <span>资产类型 <b class="kind-${kind.cls}" style="color:var(--text)">${esc(kind.short)}</b></span>
      <span>类别 <b>${esc(a.category)}</b></span>
      <span>许可 <b>${esc((a.spdx || []).join(' / '))}</b></span>
      <span>体积 <b>${(a.bytes / 1024).toFixed(1)} KiB</b></span>
      <span>mesh <b>${a.meshes}</b></span>
      <span>材质 <b>${a.materials}</b></span>
      <span>内嵌贴图 <b>${a.images_embedded}</b></span>
      <span>场景 <b>${a.scenes}</b></span>
      <span>清单声明动画 <b>${(a.animations || []).length}</b></span>
      <span>运行时解析动画 <b id="rtClips">—</b></span>
    </div>
    <div style="margin-top:6px"><span class="chip kind-${kind.cls}">${esc(kind.short)}</span>${tags.join('')}</div>
    <div class="purpose">类型判定：${esc(kind.long)}</div>
    <div class="purpose">测试用途：${esc(a.purpose)}</div>
    ${credit}
    <div class="purpose">导出器：${esc(a.generator || '—')} · 来源：KhronosGroup/glTF-Sample-Assets（本地副本，运行时零外链）</div>
  `;
}

function syncClipControls(): void {
  const hasClips = state.clips.length > 0;
  controlsEl.hidden = !hasClips;
  // 无动画资产也要把「运行时解析动画」写成 0，不能留 "—"，
  // 更不能让上一件资产的 clip 选项残留在 select 里。
  const rt = document.getElementById('rtClips');
  if (rt) rt.textContent = String(state.clips.length);
  if (!hasClips) {
    clipSel.innerHTML = '';
    progress.value = '0';
    timeLabel.textContent = '0.00 / 0.00 s';
    return;
  }
  clipSel.innerHTML = state.clips.map((c, i) =>
    `<option value="${i}">${esc(c.name || `clip ${i}`)} (${c.duration.toFixed(2)}s)</option>`).join('');
  clipSel.value = String(state.activeClip);
  playBtn.textContent = state.playing ? '暂停' : '播放';
}

async function loadAsset(a: ManifestAsset): Promise<void> {
  setStatus('加载中…');
  state.loadError = null;
  disposeCurrent();
  renderInfo(a);
  const url = POSTER_BASE + a.file;
  try {
    const gltf = await gltfLoader.loadAsync(url);
    const root: THREE.Object3D = gltf.scene;
    state.current = a;
    state.root = root;
    state.clips = Array.isArray(gltf.animations) ? gltf.animations : [];
    scene.add(root);
    fitCamera(root);

    if (state.clips.length) {
      state.mixer = new THREE.AnimationMixer(root);
      state.actions = state.clips.map(c => state.mixer!.clipAction(c));
      state.actions.forEach(act => act.setLoop(THREE.LoopRepeat, Infinity));
      state.activeClip = 0;
      state.actions[0].play();
      state.playing = true;
    }
    syncClipControls();
    updateCurrentBadge(a);
    document.querySelectorAll('.item').forEach(el =>
      el.classList.toggle('active', (el as HTMLElement).dataset.name === a.name));
    setStatus(`已加载 · ${state.clips.length} 个动画片段`);
    console.log(`[AssetsLab] loaded ${a.name}: clips=${state.clips.length}, meshes=${a.meshes}`);
  } catch (e) {
    const msg = (e as Error).message || String(e);
    state.loadError = msg;
    state.current = null;
    updateCurrentBadge(null, msg);
    setStatus('加载失败：' + msg, true);
    console.error('[AssetsLab] load failed', a.file, e);
    throw e;
  } finally {
    refreshOfflineBadge();
  }
}

function selectClip(i: number): void {
  if (!state.mixer || !state.actions[i]) return;
  state.mixer.stopAllAction();
  state.actions[i].reset().play();
  state.activeClip = i;
  state.playing = true;
  clipSel.value = String(i);
  playBtn.textContent = '暂停';
}

function setPlaying(v: boolean): void {
  state.playing = v;
  state.actions[state.activeClip]?.setEffectiveTimeScale(v ? 1 : 0);
  playBtn.textContent = v ? '暂停' : '播放';
}

// ---------------------------------------------------------------- 海报网格列表
function posterHtml(a: ManifestAsset): string {
  if (!a.poster) return `<div class="poster-missing">尚未拍摄海报</div>`;
  // 不用内联 onerror：CSP 下内联处理器会被拦，且引号嵌套易坏。统一在 renderList 末尾绑定。
  return `<img class="poster" src="${esc(POSTER_BASE + a.poster)}" alt="${esc(a.name)} 模型海报" loading="lazy">`;
}

/** 海报缺失时降级成占位块，网格里绝不出现裂图 */
function bindPosterFallback(): void {
  listEl.querySelectorAll<HTMLImageElement>('.item .poster').forEach(img => {
    img.addEventListener('error', () => {
      const box = document.createElement('div');
      box.className = 'poster-missing';
      box.textContent = '海报缺失';
      img.replaceWith(box);
    }, { once: true });
  });
}

function renderList(): void {
  const m = state.manifest;
  if (!m) return;
  const q = filterInput.value.trim().toLowerCase();
  const byFile = new Map(m.assets.map(a => [a.file, a]));
  let shown = 0;
  const html: string[] = [];
  for (const [catName, cat] of Object.entries(m.categories)) {
    const items = cat.assets.map(f => byFile.get(f)).filter((a): a is ManifestAsset => !!a)
      .filter(a => !q || `${a.name} ${a.category} ${a.purpose} ${(a.spdx || []).join(' ')} ${a.credit}`.toLowerCase().includes(q));
    if (!items.length) continue;
    shown += items.length;
    html.push(`<div class="group"><h3>${esc(catName)} · ${items.length}</h3><div class="card-grid">`);
    for (const a of items) {
      const anim = a.animations?.length ? `<span class="chip anim">${a.animations.length} clip</span>` : '';
      const kind = kindOfAsset(a);
      const kindChip = `<span class="chip kind-${kind.cls}">${esc(kind.short)}</span>`;
      const lic = a.attribution_required
        ? `<span class="chip ccby">CC-BY</span>` : `<span class="chip cc0">CC0</span>`;
      html.push(`<button class="item${state.current?.name === a.name ? ' active' : ''}" data-name="${esc(a.name)}"
        title="${esc(a.name)} · ${esc(a.purpose)}">
        ${posterHtml(a)}
        <span class="body">
          <span class="name">${esc(a.name)}</span>
          <span class="meta">${kindChip}${lic}${anim}<span class="chip">${(a.bytes / 1024).toFixed(0)} KiB</span></span>
        </span>
      </button>`);
    }
    // 只有 1 个资产的分组：右半格原本空着，改放「这一类测什么」的说明，别浪费界面
    if (items.length === 1) {
      html.push(`<div class="group-note"><b>这一类测什么</b>${esc(cat.purpose)}</div>`);
    }
    html.push('</div></div>');
  }
  listEl.innerHTML = html.join('') || '<div class="purpose" style="padding:10px">没有匹配的资产。</div>';
  filterStats.textContent = `显示 ${shown} / ${m.assets.length} 个 GLB · ${m.category_count} 类 · 需署名 ${m.assets.filter(a => a.attribution_required).length} 个 · 本地海报 ${m.assets.filter(a => a.poster).length} 张`;
  listEl.querySelectorAll<HTMLElement>('.item').forEach(el => {
    el.addEventListener('click', () => {
      const a = m.assets.find(x => x.name === el.dataset.name);
      if (a) void loadAsset(a).catch(() => { /* 已写入 stateEl */ });
    });
  });
  bindPosterFallback();
}

// ---------------------------------------------------------------- 页签④：作品墙
let wallItems: WallItem[] = [];
let wallActive: string | null = null;
/** 作品墙原声：4DV 官方音频是独立文件，引擎本身无音轨；
 *  这里用 <audio> 播放，明确标注「原声」，不假装逐帧同步。 */
// 原声已统一由引擎按时间轴播放；墙不再持有独立 Audio，避免双份/不同步。
function stopWallAudio(): void { /* no-op：兼容旧调用点 */ }

/** 无海报的 4DGS 用类型色块占位，明确写「无实拍海报」，不拿别的模型图冒充 */
function wallThumb(it: WallItem): string {
  if (it.poster) {
    // 两类海报：4DV 官方海报以 /models/ 开头（引擎 base 根，形如 /models/posters4d/x.jpg，
    // 单入口下真实可达路径就是它，不要再叠 /engine 前缀——用 new URL('.', location) 会错）；
    // GLB 海报是相对 compliant/ 的路径，走 POSTER_BASE（由 location.href 推导）。
    const src = it.poster.startsWith('/')
      ? it.poster   // 绝对路径（/dv/... 官方海报）直接用，不再叠 POSTER_BASE
      : POSTER_BASE + it.poster;
    return `<img src="${esc(src)}" alt="${esc(it.name)} 官方海报" loading="lazy">`;
  }
  // 无实拍海报不造假图：用该资产的真实元数据做占位（点数/时长/格式），
  // 让占位本身有信息量，而不是空白 + 与 chip 重复的「4DGS」字样。
  const label = it.kind.is4D ? '4DGS' : (it.kind.isGaussian ? '3DGS' : 'GRID');
  const detail = it.kind.is4D
    ? it.meta.split('·').slice(-2).map(s => s.trim()).filter(Boolean).join(' · ')
    : '本地网格资产';
  return `<div class="poster-missing" style="height:auto;aspect-ratio:4/3;flex-direction:column;gap:6px;color:${
    it.kind.cls === 'g4d' ? 'var(--green)' : it.kind.cls === 'g3d' ? 'var(--cyan)' : 'var(--violet)'
  }"><span style="font-size:19px;font-weight:700;letter-spacing:2px">${label}</span>
    <span style="font-size:10px;color:var(--text);letter-spacing:0;max-width:85%;text-align:center;line-height:1.5">${esc(detail)}</span>
    <span style="font-size:9px;color:var(--muted);letter-spacing:0">无实拍海报 · 数据已本地化</span></div>`;
}

function renderWallGrid(): void {
  wallItems = buildWallItems();
  const html = wallItems.map((it) => `
    <button class="wall-card" data-id="${esc(it.id)}" title="${esc(it.meta)}">
      ${wallThumb(it)}
      <span class="wb">
        <span class="wn">${esc(it.name)}</span>
        <span class="wf"><span class="chip kind-${it.kind.cls}">${esc(it.kind.short)}</span>
        <span class="chip ${it.embed ? 'rnd-webgpu' : 'rnd-three'}">${it.embed ? 'WebGPU 引擎' : 'Three.js'}</span></span>
      </span>
    </button>`).join('');
  wallGrid.innerHTML = html || '<div class="purpose" style="padding:20px">清单尚未加载。</div>';
  wallGrid.hidden = wallActive !== null;
  wallHero.hidden = wallActive === null;
  wallGrid.querySelectorAll<HTMLElement>('.wall-card').forEach((el) => {
    el.addEventListener('click', () => openWallItem(el.dataset.id || ''));
  });
  if (wallActive) renderWallHero();
}

function openWallItem(id: string): void {
  const it = wallItems.find((x) => x.id === id);
  if (!it) return;
  wallActive = id;
  wallGrid.hidden = true;
  wallHero.hidden = false;
  renderWallHero();
}

function closeWallHero(): void {
  stopWallAudio();
  wallActive = null;
  wallHero.hidden = true;
  wallGrid.hidden = false;
  wallFrame.removeAttribute('src');
}

function moveWall(delta: number): void {
  const i = wallItems.findIndex((x) => x.id === wallActive);
  const next = wallItems[i + delta];
  if (next) openWallItem(next.id);
}

function renderWallHero(): void {
  const i = wallItems.findIndex((x) => x.id === wallActive);
  const it = wallItems[i];
  if (!it) return;
  stopWallAudio();  // 切换案例必须停旧音频，否则两个案例声音叠加
  wallTitle.textContent = `${it.name} · ${it.kind.short}`;
  // 4DGS 用主渲染器 iframe（embed=1 隐藏其 UI）；网格类不塞主画布，提示去页签①
  wallFrame.src = it.embed ? it.url : 'about:blank';
  const audioBtn = `<div class="wc-m">${it.embed ? '原声由引擎按时间轴同步（无原声则静音）' : '网格预览无音频'}</div>`;
  wallCard.innerHTML = `
    <div class="wc-t">${esc(it.name)}</div>
    <div class="wc-m"><span class="chip kind-${it.kind.cls}">${esc(it.kind.short)}</span></div>
    <div class="wc-m">${esc(it.kind.long)}</div>
    <div class="wc-m">${esc(it.meta)}</div>
    <div class="wc-m">${it.embed ? '自研 WebGPU 引擎' : 'Three.js WebGL · 网格不进主画布'}</div>
    ${audioBtn}
    <button class="wc-share" id="wallClose">← 返回作品墙</button>`;
  const closeBtn = $('wallClose');
  if (closeBtn) closeBtn.addEventListener('click', closeWallHero);

  railList.innerHTML = wallItems.map((x, idx) => `
    <button class="rail-item${x.id === wallActive ? ' active' : ''}" data-id="${esc(x.id)}"
      aria-label="${esc(x.name)}" title="${esc(x.name)} · ${esc(x.kind.short)}">
      ${wallThumb(x)}<span>${esc(x.name)}</span>
    </button>`).join('');
  railList.querySelectorAll<HTMLElement>('.rail-item').forEach((el) => {
    el.addEventListener('click', () => openWallItem(el.dataset.id || ''));
  });
  const activeEl = railList.querySelector('.rail-item.active');
  if (activeEl) activeEl.scrollIntoView({ block: 'center' });
  railUp.disabled = i <= 0;
  railDown.disabled = i >= wallItems.length - 1;
}

// ---------------------------------------------------------------- 页签 / 拍照
function switchTab(t: TabKey): void {
  currentTab = t;
  const isAssets = t === 'assets';
  const isEngine = t === 'engine';
  const isFormat = t === 'format';
  const isWall = t === 'wall';
  panelAssets.hidden = !isAssets;
  panelEngine.hidden = !isEngine;
  panelFormat.hidden = !isFormat;
  panelWall.hidden = !isWall;
  tabAssets.classList.toggle('active', isAssets);
  tabEngine.classList.toggle('active', isEngine);
  tabFormat.classList.toggle('active', isFormat);
  tabWall.classList.toggle('active', isWall);
  tabAssets.setAttribute('aria-selected', String(isAssets));
  tabEngine.setAttribute('aria-selected', String(isEngine));
  tabFormat.setAttribute('aria-selected', String(isFormat));
  tabWall.setAttribute('aria-selected', String(isWall));
  // 面板从 hidden 恢复后 stage 才有尺寸，显式重算一次相机比例
  if (isAssets) requestAnimationFrame(resize);
  if (isWall) renderWallGrid();
  // 离开作品墙必须卸载 iframe：否则 339MB ONNX 在后台继续加载/占 WebGPU，
  // 且会让后续新页面 goto(waitUntil:'load') 一直等资源（探针 V19 卡住的真因）。
  if (!isWall && wallFrame.getAttribute('src')) {
    stopWallAudio();
    wallFrame.removeAttribute('src');
    wallActive = null;
  }
}

interface SnapResult { name: string; dataUrl: string; bytes: number; width: number; height: number }

/** 拍摄「当前视角」海报：先渲染一帧再取像素，配合 preserveDrawingBuffer */
function snapPoster(): SnapResult | null {
  if (!state.current) return null;
  renderer.render(scene, camera);
  const dataUrl = canvas.toDataURL('image/png');
  return {
    name: state.current.name, dataUrl, bytes: dataUrl.length,
    width: canvas.width, height: canvas.height,
  };
}

// ---------------------------------------------------------------- 事件
filterInput.addEventListener('input', renderList);
clipSel.addEventListener('change', () => selectClip(Number(clipSel.value)));
playBtn.addEventListener('click', () => setPlaying(!state.playing));
spinChk.addEventListener('change', () => { orbit.autoRotate = spinChk.checked; });
progress.addEventListener('input', () => {
  const clip = state.clips[state.activeClip];
  const act = state.actions[state.activeClip];
  if (!clip || !act || !state.mixer) return;
  act.time = (Number(progress.value) / 1000) * clip.duration;
  state.mixer.update(0);
});
tabAssets.addEventListener('click', () => switchTab('assets'));
tabEngine.addEventListener('click', () => switchTab('engine'));
tabFormat.addEventListener('click', () => switchTab('format'));
tabWall.addEventListener('click', () => switchTab('wall'));
railUp.addEventListener('click', () => moveWall(-1));
railDown.addEventListener('click', () => moveWall(1));
// 左侧菜单「4DGS 作品墙」用 #wall 直达对应页签（也支持浏览器前进/后退）
if (location.hash === '#wall') switchTab('wall');
window.addEventListener('hashchange', () => {
  switchTab(location.hash === '#wall' ? 'wall' : 'assets');
});
snapBtn.addEventListener('click', () => {
  const s = snapPoster();
  if (!s) { snapHint.textContent = '请先从左侧海报网格选择一个模型再拍摄。'; return; }
  const a = document.createElement('a');
  a.href = s.dataUrl;
  a.download = `${s.name}.png`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  snapHint.textContent = `已生成 ${s.name}.png（${s.width}×${s.height} · 当前视角）。批量统一机位海报请用 tools/snap_asset_posters.cjs。`;
});

let uiAccum = 0;
function tick(): void {
  requestAnimationFrame(tick);
  const dt = Math.min(clock.getDelta(), 0.1);
  if (state.mixer && state.playing) state.mixer.update(dt);
  orbit.update();
  renderer.render(scene, camera);

  uiAccum += dt;
  if (uiAccum >= 0.1) {
    uiAccum = 0;
    const clip = state.clips[state.activeClip];
    const act = state.actions[state.activeClip];
    if (clip && act && !progress.matches(':active')) {
      const t = Number.isFinite(act.time) ? act.time % clip.duration : 0;
      progress.value = String(Math.round((t / clip.duration) * 1000));
      timeLabel.textContent = `${t.toFixed(2)} / ${clip.duration.toFixed(2)} s`;
    }
  }
}
tick();

// ---------------------------------------------------------------- 调试/探针接口
function findByName(name: string): ManifestAsset | undefined {
  return state.manifest?.assets.find(a => a.name === name || a.file === name);
}

function snapshot() {
  return {
    current: state.current?.name ?? null,
    file: state.current?.file ?? null,
    poster: state.current?.poster ?? null,
    attributionRequired: state.current?.attribution_required ?? null,
    creditShown: !!document.querySelector('#infoBody .credit'),
    creditText: document.querySelector('#infoBody .credit')?.textContent ?? null,
    clipCount: state.clips.length,
    clips: state.clips.map(c => ({ name: c.name, duration: c.duration })),
    activeClip: state.activeClip,
    playing: state.playing,
    loadError: state.loadError,
    status: stateEl.textContent,
    currentBadge: currentBadge.textContent,
    tab: currentTab,
    posterImages: document.querySelectorAll('.item .poster').length,
    externalHosts: [...externalHosts],
    renderer: 'THREE.WebGLRenderer',
  };
}

(window as any).__assetsLabDebug = {
  list: () => state.manifest?.assets.map(a => a.name) ?? [],
  categories: () => Object.keys(state.manifest?.categories ?? {}),
  posters: () => state.manifest?.assets.map(a => ({ name: a.name, poster: a.poster ?? null })) ?? [],
  loadByName: async (name: string) => {
    const a = findByName(name);
    if (!a) throw new Error(`no such asset: ${name}`);
    await loadAsset(a);
    return snapshot();
  },
  getState: snapshot,
  getExternalHosts: () => [...externalHosts],
  getNetworkEntries: () => [...networkEntries],
  selectClip,
  setPlaying,
  switchTab,
  getTab: () => currentTab,
  /** 只读时钟探针：供 verify/probe_assets_lab.cjs V5 使用（无头 RAF 可能被节流到 ~5fps 甚至暂停，
   *  DOM 标签分支依赖 uiAccum 会随之抖动；直接读 AnimationAction.time 才是「时钟真的在走」的事实）。 */
  getClock: () => {
    const act = state.actions[state.activeClip];
    return { t: act?.time ?? 0, dur: act?.getClip()?.duration ?? 0, playing: state.playing };
  },
  snapPoster,
  getCurrentBadge: () => currentBadge.textContent,
  /** 验证底层 GLTFLoaderAdapter 修复：不把它的 object3D 加入场景，只比对 clips 数 */
  verifyAdapter: async (name: string) => {
    const a = findByName(name);
    if (!a) throw new Error(`no such asset: ${name}`);
    const adapter = new GLTFLoaderAdapter();
    const data = await adapter.loadUrl(POSTER_BASE + a.file);
    const viaData = typeof (data as any).animations === 'function' ? (data as any).animations().length : -1;
    return {
      name: a.name,
      manifestClips: (a.animations || []).length,
      adapterViaData: viaData,
      adapterViaGetter: adapter.getLastAnimations().length,
      modelType: data.modelType(),
    };
  },
  /** 阴性对照：不存在的资源必须被拒绝，不能静默成功 */
  failLoad: async (url: string) => {
    try { await gltfLoader.loadAsync(url); return 'UNEXPECTED_SUCCESS'; }
    catch (e) { return 'EXPECTED_ERROR: ' + ((e as Error).message || String(e)); }
  },
};

// ---------------------------------------------------------------- 启动
(async () => {
  try {
    // 与海报、GLB 共用同一推导基址：verify/check_assets_lab.py S6 校验
    // 「POSTER_BASE 由 window.location.href 推导 + MANIFEST 用它 fetch」。
    const res = await fetch(POSTER_BASE + 'MANIFEST.json');
    if (!res.ok) throw new Error(`MANIFEST.json HTTP ${res.status}`);
    state.manifest = await res.json() as Manifest;
    countBadge.textContent = `资产 ${state.manifest.assets.length} 个 GLB`;
    renderList();
    refreshOfflineBadge();
    console.log(`[AssetsLab] manifest loaded: ${state.manifest.assets.length} assets / ${state.manifest.category_count} categories / ${state.manifest.assets.filter(a => a.poster).length} posters`);
    // 默认就把一个模型渲染出来，避免预览区空着一片黑；优先选辨识度最高的 ToyCar
    const first = findByName('ToyCar') ?? state.manifest.assets[0];
    if (first) {
      try { await loadAsset(first); }
      catch (e) { console.warn('[AssetsLab] default asset failed', e); }
    }
  } catch (e) {
    listEl.innerHTML = `<div class="err" style="padding:10px">清单读取失败：${esc((e as Error).message)}</div>`;
    countBadge.textContent = '清单读取失败';
    console.error('[AssetsLab] manifest failed', e);
  }
  // 真实 4DGS 与 GLB 清单解耦：后端不可用不影响实验室其它页签
  await Promise.all([loadRealCases(), loadVisionaryAssets()]);
  if ((currentTab as TabKey) === 'wall') renderWallGrid();
})();
