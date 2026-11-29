// 视角轴连续插值：把连续视角坐标 viewC 映射到相邻两路视图与其混合权重 alpha。
// 用于播放器在预烘焙的 V×T 矩阵上做交叉淡入，实现「比 4D 高斯更丝滑」的拖拽/环绕手感
// （无需逐帧重渲染——这是相对体积重建方案的核心体验优势）。
export interface ViewBlend {
  vi0: number; // 下界视图索引
  vi1: number; // 上界视图索引（环形 +1）
  alpha: number; // [0,1) 混合权重，viewC 在两视图间的相对位置
}

export function viewBlend(viewC: number, total: number): ViewBlend {
  const f = ((viewC % total) + total) % total; // 环形归一到 [0,total)
  const vi0 = Math.floor(f) % total;
  const vi1 = (vi0 + 1) % total;
  const alpha = f - Math.floor(f);
  return { vi0, vi1, alpha };
}

/**
 * P1-4 位姿感知插值：用 manifest.view_details 的**真实方位角**替代「等间隔索引」。
 *
 * 旧 viewBlend 假设 8/16 个机位严格均分 360°，一旦采集非等间隔（补拍、缺机位、
 * 合成中间视角不等距），视角轴读数与实际观察角就会错开，拖拽手感也会忽快忽慢。
 * 这里把连续视角坐标先归一成 [0,360) 的角度，再在 azimuth 数组里找区间并按
 * 真实角距算 alpha —— 等间隔时结果与 viewBlend 完全一致（有回归判据）。
 *
 * azimuths 必须严格递增、长度 === total、元素落在 [0,360)；末尾一段环形回到 360°。
 * 契约不满足时回退 viewBlend，保证旧资产（无 view_details）零回归。
 */
export function viewBlendByAzimuth(
  viewC: number,
  total: number,
  azimuths: readonly number[] | null | undefined
): ViewBlend {
  const fallback = viewBlend(viewC, total);
  if (!azimuths || azimuths.length !== total || total < 2) return fallback;
  for (let i = 0; i < total; i++) {
    const a = azimuths[i];
    if (!Number.isFinite(a) || a < 0 || a >= 360) return fallback;
    if (i > 0 && a <= azimuths[i - 1]) return fallback;
  }
  const norm = (((viewC % total) + total) % total) / total;
  const theta = norm * 360;
  let i = total - 1;
  for (let k = 0; k < total; k++) {
    if (theta < azimuths[k]) { i = k - 1; break; }
  }
  const vi0 = (i + total) % total;
  const vi1 = (vi0 + 1) % total;
  const a0 = azimuths[vi0];
  const a1 = vi1 === 0 ? azimuths[0] + 360 : azimuths[vi1];
  const span = Math.max(a1 - a0, 1e-6);
  const clamped = theta < a0 ? theta + 360 : theta; // 落在 [0, az[0]) 的环形段
  const alpha = Math.min(1, Math.max(0, (clamped - a0) / span));
  return { vi0, vi1, alpha };
}

/**
 * P1-4 双影暴露压缩：把线性 alpha 换成归一化 sigmoid。
 *
 * 45° 稀疏采集的视差无法用 2D warp 补（光流前后向一致性仅 9.3%，位姿平面
 * 重投影撕裂，见 verify/probe_warp_refine.py / probe_pose_geometry.py），
 * 但可以让「两张错位帧各半透明」只出现在很窄的角度区间：k=6 时
 * ∫min(w,1−w)dx 从 0.25 降到 0.184972（−26%，verify/audit_view_weight.py）。
 * 结果仍是两张真实帧的加权和，不会引入任何 warp 伪影。
 *
 * k<=0 时退化为线性（阴性对照开关 forceLinearViewWeight 用）。
 */
export const VIEW_WEIGHT_K = 6;

export function sharpenViewAlpha(alpha: number, k: number = VIEW_WEIGHT_K): number {
  if (k <= 0 || !Number.isFinite(alpha)) return alpha;
  const s = (x: number) => 1 / (1 + Math.exp(-k * (x - 0.5)));
  const s0 = s(0), s1 = s(1);
  return Math.min(1, Math.max(0, (s(alpha) - s0) / (s1 - s0)));
}

/** 视角轴 UI 读数用：把归一化 [0,1) 位置映射成真实方位角（度）。 */
export function azimuthAt(normView: number, azimuths: readonly number[] | null | undefined): number {
  if (!azimuths || azimuths.length < 2) return (((normView % 1) + 1) % 1) * 360;
  const b = viewBlendByAzimuth(normView * azimuths.length, azimuths.length, azimuths);
  const a0 = azimuths[b.vi0];
  const a1 = b.vi1 === 0 ? azimuths[0] + 360 : azimuths[b.vi1];
  return (a0 + (a1 - a0) * b.alpha) % 360;
}
