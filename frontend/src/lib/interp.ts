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
