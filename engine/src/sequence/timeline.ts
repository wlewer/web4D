/**
 * 分段流式的时间轴纯函数。
 *
 * 单独成模块的目的：边界/回绕/浮点误差是最容易出回归的地方，
 * 用 node 直接跑 `verify/check_sequence_timeline.mjs` 做可证伪单测，
 * 不依赖浏览器与 GPU。
 */
export interface SeqSeg {
  start: number;
  dur: number;
}

/** 归一化到 [0,1)：与 web4d-boot 原实现一致（处理负值/越界） */
export function normalizeTime(next: number): number {
  return ((next % 1) + 1) % 1;
}

/**
 * 绝对秒 → 段下标；越界钳到首/尾段。
 * 注意浮点：0.9*50 = 45.00000000000001，44.99999999999999 属于第 9 段（40–45s），
 * 测试里显式覆盖这两个值，避免"到 45s 却显示上一段"的误判。
 */
export function segmentIndexAt(segs: readonly SeqSeg[], abs: number): number {
  if (segs.length === 0) return -1;
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (abs >= s.start && abs < s.start + s.dur) return i;
  }
  return abs < segs[0].start ? 0 : segs.length - 1;
}

/** 预取提前量（窗口比例）：短段（timtalk 尾段 0.7s）进入即预取 */
export function prefetchAt(dur: number): number {
  return dur <= 3 ? 0.05 : 0.4;
}

/** 段内局部时间：钳到 [0, dur]，供 Time4D uniform 使用 */
export function localTimeAt(seg: SeqSeg, abs: number): number {
  return Math.min(Math.max(abs - seg.start, 0), seg.dur);
}

/** 环形下一段 */
export function nextIndex(i: number, n: number): number {
  return n <= 0 ? 0 : (i + 1) % n;
}
