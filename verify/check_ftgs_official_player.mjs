#!/usr/bin/env node
/**
 * 跨引擎读通（三实现对照）：FreeTimeGS 官方播放器解析器 ↔ 我们的容器解码
 * ======================================================================
 *
 * 前两轮的所有判据都有一个共同盲区：**读写两边都是我们自己写的**。
 * `check_platform_import.py` 的 A2 闭环（.4dgs → .ftgs.ply → .4dgs）能全绿，
 * 是因为闭环两端共用同一套对 header 的理解。**自己的 reader 不会告发自己的 writer。**
 *
 * 本脚本把其中一端换成第三方：直接 import `vendors/FreeTimeGS/player/src/ftgs.js`
 * 的 `readFTGS()`（FreeTimeGS 仓库自带的官方解析器，Apache-2.0），用它读我们导出的
 * `.ftgs.ply`，再与 `.4dgs` 容器的解码结果逐点比。
 *
 * 判据：
 *   P1 官方解析器接受文件（parseHeader 的全部硬断言通过）
 *   P2 positionTime.xyz === POS0            （f32 直传，必须逐位相同）
 *   P3 positionTime.time ≈ μt/D             （归一化）
 *   P4 velocityDuration.xyz === MOTN·D      （FTGS 的 velocity 单位是 scene units / 归一化时间）
 *   P5 covarianceA/B ≈ COV6                 （官方用 quat+exp(2·logScale) 重算，我们存 Σ）
 *   P6 alpha === OPAC                       （sigmoid(logit(x)) 往返）
 *   P7 **时间窗保真**：velocityDuration.w === σT/D
 *      ← 官方 player 做 `duration = max(header.min_duration, exp(log_duration))`。
 *        header 若照抄 FTGS 训练侧的 0.02，窄窗资产会被整体抬宽，且不报错。
 *   P8 语义一致性：用官方运行时公式算 9 个归一化时刻的 pos/alpha，与容器公式比
 *
 * 用法：
 *   node verify/check_ftgs_official_player.mjs \
 *     --4dgs verify/out/native4d-wedding.4dgs \
 *     --ftgs verify/out/platform/wedding.ftgs.ply \
 *     --duration 11
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const VIEWER = path.join(ROOT, '4dgs-viewer');
const FTGS_PLAYER = path.join(ROOT, 'vendors', 'FreeTimeGS', 'player', 'src', 'ftgs.js');

const args = process.argv.slice(2);
const getArg = (flag, dflt) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : dflt;
};

const file4dgs = path.resolve(ROOT, getArg('--4dgs', 'verify/out/native4d-wedding.4dgs'));
const fileFtgs = path.resolve(ROOT, getArg('--ftgs', 'verify/out/platform/wedding.ftgs.ply'));
const duration = Number(getArg('--duration', '11'));

const failures = [];
function check(name, ok, detail = '') {
  console.log(`  [${ok ? '✓' : '✗'}] ${name}${detail ? '  ' + detail : ''}`);
  if (!ok) failures.push(name);
  return ok;
}

/** IEEE 754 half → float。Node 22 的 Float16Array 尚不稳定，自己实现最稳。 */
function f16ToF32(h) {
  const s = (h & 0x8000) >> 15;
  const e = (h & 0x7c00) >> 10;
  const f = h & 0x03ff;
  if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024);
  if (e === 31) return f ? NaN : (s ? -Infinity : Infinity);
  return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
}

const toF32Array = (u16) => {
  const out = new Float32Array(u16.length);
  for (let i = 0; i < u16.length; i++) out[i] = f16ToF32(u16[i]);
  return out;
};

const relMax = (a, b, stride = 1) => {
  let m = 0;
  const n = a.length / stride;
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < stride; c++) {
      const x = a[i * stride + c], y = b[i * stride + c];
      const den = Math.max(Math.abs(x), Math.abs(y), 1e-12);
      const r = Math.abs(x - y) / den;
      if (r > m) m = r;
    }
  }
  return m;
};

async function main() {
  for (const f of [file4dgs, fileFtgs]) {
    if (!fs.existsSync(f)) throw new Error(`找不到文件：${f}`);
  }
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('--duration 必须是正数');

  console.log('='.repeat(78));
  console.log('跨引擎读通：FreeTimeGS 官方解析器 ↔ 我们的容器（三实现对照）');
  console.log('='.repeat(78));
  console.log(`  .4dgs : ${path.relative(ROOT, file4dgs)}`);
  console.log(`  .ftgs : ${path.relative(ROOT, fileFtgs)}`);
  console.log(`  时长  : ${duration} s`);

  // ---------------------------------------------------------------- 1
  console.log('\n[1] 编译 TS 解码器并解析 .4dgs');
  const outDir = path.join(VIEWER, '.tmp-4dgs-official');
  fs.rmSync(outDir, { recursive: true, force: true });
  const tscJs = path.join(VIEWER, 'node_modules', 'typescript', 'bin', 'tsc');
  if (!fs.existsSync(tscJs)) throw new Error(`找不到 tsc：${tscJs}（先在 4dgs-viewer 里 npm i）`);
  execFileSync(process.execPath, [
    tscJs, 'src/io/4dgs_container.ts',
    '--outDir', '.tmp-4dgs-official',
    '--target', 'ES2022', '--module', 'ESNext',
    '--moduleResolution', 'bundler', '--skipLibCheck', '--strict',
  ], { cwd: VIEWER, stdio: 'pipe' });

  const mod = await import(pathToFileURL(path.join(outDir, '4dgs_container.js')).href);
  const ctr = await mod.parse4DGS(new Uint8Array(fs.readFileSync(file4dgs)));
  const n = ctr.header.numPoints;
  console.log(`  ${n} 点 · shDegree=${ctr.header.shDegree} · ${ctr.sections.size} sections`);

  const POS0 = ctr.float32('pos0');
  const COV6 = ctr.float32('cov6');
  const OPAC = ctr.float32('opacity');
  const SH0C = toF32Array(ctr.float16('sh'));
  const MOTN = toF32Array(ctr.float16('motion'));
  const MUT0 = toF32Array(ctr.float16('mu_t'));
  const SGMT = toF32Array(ctr.float16('sigma_t'));
  check('容器解码成功（CRC 全通过）', POS0.length === n * 3);

  // ---------------------------------------------------------------- 2
  console.log('\n[2] 用 FreeTimeGS 官方解析器读我们导出的 .ftgs.ply');
  if (!fs.existsSync(FTGS_PLAYER)) {
    throw new Error(`找不到 FreeTimeGS 官方解析器：${FTGS_PLAYER}`);
  }
  const ftgsMod = await import(pathToFileURL(FTGS_PLAYER).href);
  const blob = new Blob([fs.readFileSync(fileFtgs)]);

  let model = null;
  let parseErr = null;
  try {
    model = await ftgsMod.readFTGS(blob, { maxPoints: Infinity });
  } catch (e) {
    parseErr = e;
  }
  check('P1 官方 readFTGS 接受文件', model !== null,
    parseErr ? `抛错：${parseErr.message}` : `count=${model?.count} degree=${model?.degree}`);
  if (!model) {
    console.log('\n官方解析器拒绝了我们的产物，后续判据无法进行。');
    console.log('='.repeat(78));
    process.exit(1);
  }

  check('  P1b 点数一致', model.count === n, `${model.count} vs ${n}`);
  check('  P1c 官方读到的 min_duration', model.minDuration > 0, `=${model.minDuration}`);
  const k = model.coefficients;
  const shCols = 3 * k;
  check('  P1d SH 系数个数与容器一致', shCols === SH0C.length / n,
    `官方 ${shCols} vs 容器 ${SH0C.length / n}`);

  const pt = model.positionTime;      // [x,y,z,time] × n
  const vd = model.velocityDuration;  // [vx,vy,vz,duration] × n
  const covA = model.covarianceA;     // [xx,xy,xz,yy]
  const covB = model.covarianceB;     // [yz,zz,alpha,0]

  // ---------------------------------------------------------------- 3
  console.log('\n[3] 逐字段比对（官方读到的 ↔ 容器解出的）');

  // P2 位置：两边都是 f32 直传，必须逐位相同
  const wantPos = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    wantPos[i * 3] = POS0[i * 3];
    wantPos[i * 3 + 1] = POS0[i * 3 + 1];
    wantPos[i * 3 + 2] = POS0[i * 3 + 2];
  }
  const gotPos = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    gotPos[i * 3] = pt[i * 4];
    gotPos[i * 3 + 1] = pt[i * 4 + 1];
    gotPos[i * 3 + 2] = pt[i * 4 + 2];
  }
  let posExact = true;
  for (let i = 0; i < n * 3; i++) if (gotPos[i] !== wantPos[i]) { posExact = false; break; }
  check('P2 positionTime.xyz 与 POS0 逐位相同', posExact, `max|Δ|=${relMax(gotPos, wantPos)}`);

  // P3 时间中心：归一化 μt/D
  const wantT = new Float64Array(n);
  for (let i = 0; i < n; i++) wantT[i] = MUT0[i] / duration;
  let tErr = 0;
  for (let i = 0; i < n; i++) {
    const r = Math.abs(pt[i * 4 + 3] - wantT[i]) / Math.max(Math.abs(wantT[i]), 1e-9);
    if (r > tErr) tErr = r;
  }
  check('P3 positionTime.time = μt/D', tErr < 2e-3, `max rel=${tErr.toExponential(2)}`);

  // P4 速度：FTGS 单位是 scene units / 归一化时间 → 容器 motion(单位/秒) × D
  const wantV = new Float32Array(n * 3);
  for (let i = 0; i < n * 3; i++) wantV[i] = MOTN[i] * duration;
  const gotV = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    gotV[i * 3] = vd[i * 4];
    gotV[i * 3 + 1] = vd[i * 4 + 1];
    gotV[i * 3 + 2] = vd[i * 4 + 2];
  }
  check('P4 velocityDuration.xyz = MOTN·D', relMax(gotV, wantV) < 2e-3,
    `max rel=${relMax(gotV, wantV).toExponential(2)}`);

  // P5 协方差：官方用 quat+exp(2·logScale) 重算，我们存的是 Σ
  const gotCov = new Float32Array(n * 6);
  for (let i = 0; i < n; i++) {
    gotCov[i * 6] = covA[i * 4];
    gotCov[i * 6 + 1] = covA[i * 4 + 1];
    gotCov[i * 6 + 2] = covA[i * 4 + 2];
    gotCov[i * 6 + 3] = covA[i * 4 + 3];
    gotCov[i * 6 + 4] = covB[i * 4];
    gotCov[i * 6 + 5] = covB[i * 4 + 1];
  }
  // 口径说明：Σ 的非对角项可能接近 0，逐元素相对误差在零点附近无意义（会假红）。
  // 用 Frobenius 归一化的整体相对误差做主判据，逐元素 p99 作辅助观察。
  const covErr = relMax(gotCov, COV6);
  let num = 0, den = 0;
  const elemRel = [];
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 6; c++) {
      const a = gotCov[i * 6 + c], b = COV6[i * 6 + c];
      num += (a - b) * (a - b);
      den += b * b;
      elemRel.push(Math.abs(a - b) / Math.max(Math.abs(b), 1e-12));
    }
  }
  const covFro = Math.sqrt(num / den);
  elemRel.sort((x, y) => x - y);
  const covP99 = elemRel[Math.floor(elemRel.length * 0.99)];
  check('P5 covarianceA/B = COV6（Σ 重算往返）', covFro < 1e-4,
    `Frobenius rel=${covFro.toExponential(2)} · 逐元素 p99=${covP99.toExponential(2)}`
    + ` · max=${covErr.toExponential(2)}（接近 0 的元素放大相对误差，仅参考）`);

  // P6 alpha
  let alphaErr = 0;
  for (let i = 0; i < n; i++) {
    const r = Math.abs(model.alpha[i] - OPAC[i]) / Math.max(OPAC[i], 1e-9);
    if (r > alphaErr) alphaErr = r;
  }
  check('P6 alpha = OPAC（sigmoid∘logit 往返）', alphaErr < 1e-4, `max rel=${alphaErr.toExponential(2)}`);

  // P7 **时间窗保真**
  // 输出倍率：官方 player 实际会用的 σ（归一化）；期望：容器里的 σT/D
  const gotSigma = new Float64Array(n);
  const wantSigma = new Float64Array(n);
  let clamped = 0, clampedPts = 0, maxSigRel = 0;
  for (let i = 0; i < n; i++) {
    gotSigma[i] = vd[i * 4 + 3];
    wantSigma[i] = SGMT[i] > 0 ? SGMT[i] / duration : -1; // <0 表示恒活跃（容器契约 σT<=0）
    if (wantSigma[i] <= 0) continue;
    clampedPts++;
    const r = Math.abs(gotSigma[i] - wantSigma[i]) / wantSigma[i];
    if (r > 1e-6) clamped++;
    if (r > maxSigRel) maxSigRel = r;
  }
  const clampRatio = clampedPts > 0 ? clamped / clampedPts : 0;
  check('P7 时间窗未被 min_duration 钳制', clampRatio === 0,
    `被钳 ${clamped}/${clampedPts} (${(clampRatio * 100).toFixed(1)}%) · max rel=${maxSigRel.toExponential(2)}`
    + ` · header.min_duration=${model.minDuration}`);

  // 恒活跃点（σT<=0）在 FTGS 通道里必须仍是"全片可见"，不能被写成极窄窗
  let aliveBad = 0, alivePts = 0;
  for (let i = 0; i < n; i++) {
    if (SGMT[i] > 0) continue;
    alivePts++;
    // 要求：整片内任一时刻门控 ≥ 0.99
    const s = gotSigma[i];
    const worst = Math.exp(-0.5 * Math.pow(1.0 / s, 2));
    if (!(worst >= 0.99)) aliveBad++;
  }
  if (alivePts > 0) {
    check('P7b 恒活跃点(σT<=0)仍是全片可见', aliveBad === 0,
      `${aliveBad}/${alivePts} 退化成瞬闪`);
  } else {
    console.log('  [-] P7b 该资产无 σT<=0 的恒活跃点，跳过');
  }

  // P8 语义一致性：官方运行时公式 vs 容器公式
  // 口径说明：位置误差按「场景尺度（bbox 对角线）」归一化，alpha 用绝对差。
  // 用逐点相对误差会在点经过原点、alpha→0 时爆到 100%（那是口径病，不是缺陷）。
  const times = [0, 0.0625, 0.125, 0.25, 0.375, 0.5, 0.625, 0.875, 1];
  let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 3; c++) {
      const v = POS0[i * 3 + c];
      if (v < lo[c]) lo[c] = v;
      if (v > hi[c]) hi[c] = v;
    }
  }
  const sceneDiag = Math.max(
    Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]), 1e-6);
  let semPosAbs = 0, semAlphaAbs = 0;
  const sample = Math.min(n, 20000);
  const step = Math.max(1, Math.floor(n / sample));
  for (const t of times) {
    for (let i = 0; i < n; i += step) {
      const ts = t * duration;
      // 官方：pos = position + velocity·(t − center)
      for (let c = 0; c < 3; c++) {
        const off = pt[i * 4 + c] + vd[i * 4 + c] * (t - pt[i * 4 + 3]);
        const ctr = POS0[i * 3 + c] + MOTN[i * 3 + c] * (ts - MUT0[i]);
        const d = Math.abs(off - ctr);
        if (d > semPosAbs) semPosAbs = d;
      }
      // 官方：alpha = baseAlpha·exp(−0.5·(dt/σ)²)
      const dtOff = t - pt[i * 4 + 3];
      const aOff = model.alpha[i] * Math.exp(-0.5 * Math.pow(dtOff / gotSigma[i], 2));
      let aCtr;
      if (SGMT[i] > 0) {
        const dtCtr = ts - MUT0[i];
        aCtr = OPAC[i] * Math.exp(-0.5 * Math.pow(dtCtr / SGMT[i], 2));
      } else {
        aCtr = OPAC[i];
      }
      const da = Math.abs(aOff - aCtr);
      if (da > semAlphaAbs) semAlphaAbs = da;
    }
  }
  const posNorm = semPosAbs / sceneDiag;
  check('P8a 位置求值一致（9 时刻 × 采样点）', posNorm < 1e-3,
    `max|Δ|=${semPosAbs.toExponential(2)} = 场景对角线 ${(posNorm * 100).toExponential(2)}%`);
  check('P8b 不透明度求值一致（9 时刻 × 采样点）', semAlphaAbs < 2e-3,
    `max|Δα|=${semAlphaAbs.toExponential(2)}（alpha∈[0,1]）`);

  // ---------------------------------------------------------------- 4
  console.log('\n[4] 汇总');
  console.log(`  官方解析器读通 ${n} 点；位置逐位相同、协方差 Frobenius ${covFro.toExponential(1)}、`
    + `alpha ${alphaErr.toExponential(1)}`);
  console.log(`  时间窗：被钳 ${(clampRatio * 100).toFixed(1)}%，最大偏差 ${maxSigRel.toExponential(2)}`);

  // ---------------------------------------------------------------- 5
  // 阴性对照：把 header 的 min_duration 改回 FTGS 训练侧的 0.02（即修复前的写法），
  // 必须**复现**被钳与 α 失真。否则 P7/P8b 两条判据就是摆设——它们分不清
  // 「导出的确实是真值」和「两边都错得一样」。
  console.log('\n[5] 阴性对照：把 min_duration 改回 0.02（修复前的写法）');
  const rawBuf = fs.readFileSync(fileFtgs);
  const text1M = rawBuf.subarray(0, Math.min(rawBuf.length, 1 << 20)).toString('latin1');
  const mMin = /comment min_duration [^\n]*\n/.exec(text1M);
  if (!mMin) throw new Error('ftgs.ply 头部缺少 min_duration 注释，无法做阴性对照');
  const mutated = Buffer.concat([
    rawBuf.subarray(0, mMin.index),
    Buffer.from('comment min_duration 0.02\n', 'latin1'),
    rawBuf.subarray(mMin.index + mMin[0].length),
  ]);
  const modelBad = await ftgsMod.readFTGS(new Blob([mutated]), { maxPoints: Infinity });
  check('E0 变异文件本身仍被官方解析器接受（不是靠损坏文件骗过判据）', modelBad.count === n,
    `min_duration=${modelBad.minDuration}`);

  let clampBad = 0, maxSigBad = 0;
  for (let i = 0; i < n; i++) {
    if (SGMT[i] <= 0) continue;
    const want = SGMT[i] / duration;
    const got = modelBad.velocityDuration[i * 4 + 3];
    const r = Math.abs(got - want) / want;
    if (r > 1e-6) clampBad++;
    if (r > maxSigBad) maxSigBad = r;
  }
  const clampBadRatio = clampedPts > 0 ? clampBad / clampedPts : 0;
  // 阈值说明：不设「≥50% 被钳」——被钳比例取决于该资产的 σ 分布（婚礼 79.6%、
  // 火箭 48.3%，都远高于 0.1）。真正定义「系统性失真」的是「有可观比例的图元
  // 行为错了」+「至少一部分被抬宽 2 倍以上」。1/10 的图元肉眼必定可见。
  check('E1 改回 0.02 后时间窗必须被钳（复现缺陷）',
    clampBadRatio > 0.1 && maxSigBad > 1.0,
    `被钳 ${(clampBadRatio * 100).toFixed(1)}% · max rel=${maxSigBad.toExponential(1)}`);

  let alphaBad = 0;
  for (const t of times) {
    for (let i = 0; i < n; i += step) {
      const dt = t - modelBad.positionTime[i * 4 + 3];
      const aBad = modelBad.alpha[i]
        * Math.exp(-0.5 * Math.pow(dt / modelBad.velocityDuration[i * 4 + 3], 2));
      const aCtr = SGMT[i] > 0
        ? OPAC[i] * Math.exp(-0.5 * Math.pow((t * duration - MUT0[i]) / SGMT[i], 2))
        : OPAC[i];
      const d = Math.abs(aBad - aCtr);
      if (d > alphaBad) alphaBad = d;
    }
  }
  check('E2 被钳后不透明度必须显著失真（画面级）', alphaBad > 0.05,
    `max|Δα|=${alphaBad.toExponential(2)}（修复后为 ${semAlphaAbs.toExponential(2)}）`);

  // ---------------------------------------------------------------- 6
  console.log('\n' + '='.repeat(78));
  if (failures.length) {
    console.log(`失败 ${failures.length} 项：`);
    for (const f of failures) console.log(`  - ${f}`);
    console.log('='.repeat(78));
    process.exit(1);
  }
  console.log(`全部通过（${fileFtgs.includes('platform') ? 'platform' : 'custom'} 样例）`);
  console.log('='.repeat(78));
}

main().catch((e) => {
  console.error('\n[fatal]', e.message);
  process.exit(2);
});
