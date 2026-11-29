// 分段流式时间轴的纯函数单测（node 原生 type-stripping，不需要浏览器/GPU）。
// 运行：node --experimental-strip-types verify/check_sequence_timeline.mjs
import assert from 'node:assert/strict';
import {
  normalizeTime,
  segmentIndexAt,
  prefetchAt,
  localTimeAt,
  nextIndex,
} from '../4dgs-viewer/src/sequence/timeline.ts';

const segs = Array.from({ length: 10 }, (_, i) => ({ start: i * 5, dur: 5 }));
const tail = [...Array.from({ length: 9 }, (_, i) => ({ start: i * 5, dur: 5 })), { start: 45, dur: 0.7 }];

let n = 0;
const eq = (a, b, msg) => { assert.equal(a, b, msg); n++; };

// 归一化
eq(normalizeTime(0), 0);
eq(Number(normalizeTime(1).toFixed(6)), 0);
eq(normalizeTime(-0.1) > 0.89, true, '负时间应回绕');
eq(Number(normalizeTime(-0.1).toFixed(3)), 0.9);

// 段下标：常规边界 + 浮点边界 + 越界钳制
eq(segmentIndexAt(segs, 0), 0);
eq(segmentIndexAt(segs, 4.999), 0);
eq(segmentIndexAt(segs, 5), 1);
eq(segmentIndexAt(segs, 25), 5);
eq(segmentIndexAt(segs, 44.99999999999999), 8, '0.9*50 的浮点下界应落在第 9 段');
eq(segmentIndexAt(segs, 45.00000000000001), 9, '浮点上界应落在第 10 段');
eq(segmentIndexAt(segs, 49.999), 9);
eq(segmentIndexAt(segs, 50), 9, '恰好等于总长钳到末段');
eq(segmentIndexAt(segs, -1), 0);
eq(segmentIndexAt([], 1), -1);

// 短尾段（timtalk 0.7s）
eq(segmentIndexAt(tail, 45.1), 9);
eq(segmentIndexAt(tail, 45.7), 9, '末段右闭区间的钳制由调用方使用，index 仍为末段');

// 预取提前量
eq(prefetchAt(5), 0.4);
eq(prefetchAt(3), 0.05);
eq(prefetchAt(0.7), 0.05);

// 段内局部时间钳制
eq(localTimeAt({ start: 20, dur: 5 }, 22.5), 2.5);
eq(localTimeAt({ start: 20, dur: 5 }, 19), 0);
eq(localTimeAt({ start: 20, dur: 5 }, 30), 5);

// 环形
eq(nextIndex(9, 10), 0);
eq(nextIndex(0, 1), 0, '单段应原地');
eq(nextIndex(0, 0), 0, '空数组防御');

console.log(`PASS sequence timeline: ${n} assertions`);
