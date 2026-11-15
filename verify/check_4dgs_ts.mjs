#!/usr/bin/env node
/**
 * 双实现对照：Python 参考实现 vs TypeScript 独立实现
 * ==================================================
 *
 * 规范能不能被「第二份独立写出来的代码」读通，是容器是否真的自描述的唯一严肃判据。
 * 只有一份实现时，任何字节布局都能"跑通"——那只是那份代码的私有约定。
 *
 * 判据：
 *   1. 精确项（必须完全相等）：文件 sha256 / TOC 全字段 / motion_bin sha256 /
 *      pos0·opac·sh 的原始字节 sha256
 *   2. 数值项（容差内）：pos0 各列和 / opac 和 / |motion| 最大值 / muT 极值 / sigmaT 中位
 *      说明：浮点求和顺序不同会导致末位差异，故用容差而非等号——这是有意的，
 *      若强行要求等号，反而会掩盖"两边算法不同但都正确"的事实。
 *
 * 用法：
 *   node verify/check_4dgs_ts.mjs [--4dgs verify/out/native4d-wedding.4dgs]
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const VIEWER = path.join(ROOT, '4dgs-viewer');

const args = process.argv.slice(2);
const getArg = (flag, dflt) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : dflt;
};

const file4dgs = path.resolve(ROOT, getArg('--4dgs', 'verify/out/native4d-wedding.4dgs'));
const pySummaryPath = path.resolve(ROOT, getArg('--summary', 'verify/out/container-summary.json'));

const failures = [];
function check(name, ok, detail = '') {
  console.log(`  [${ok ? '✓' : '✗'}] ${name}${detail ? '  ' + detail : ''}`);
  if (!ok) failures.push(name);
  return ok;
}

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

async function main() {
  if (!fs.existsSync(file4dgs)) throw new Error(`找不到容器文件：${file4dgs}`);
  if (!fs.existsSync(pySummaryPath)) throw new Error(`找不到 Python 摘要：${pySummaryPath}（先跑 check_4dgs_container.py）`);

  console.log('='.repeat(78));
  console.log('4DGS 容器 v0.1 · 双实现对照（Python ↔ TypeScript）');
  console.log('='.repeat(78));

  // ---- 1. 编译 TS 解码器（不用打包器，保持「无依赖」）----
  console.log('\n[1] 编译独立 TS 解码器');
  const outDir = path.join(VIEWER, '.tmp-4dgs');
  fs.rmSync(outDir, { recursive: true, force: true });
  // Windows 下 node_modules/.bin/tsc 是 shell 脚本，spawnSync 无法直接执行；
  // 统一用 node + typescript/bin/tsc 调用，跨平台一致。
  const tscJs = path.join(VIEWER, 'node_modules', 'typescript', 'bin', 'tsc');
  if (!fs.existsSync(tscJs)) throw new Error(`找不到 tsc：${tscJs}（先在 4dgs-viewer 里 npm i）`);
  execFileSync(
    process.execPath,
    [
      tscJs,
      'src/io/4dgs_container.ts',
      '--outDir', '.tmp-4dgs',
      '--target', 'ES2022',
      '--module', 'ESNext',
      '--moduleResolution', 'bundler',
      '--skipLibCheck',
      '--strict',
    ],
    { cwd: VIEWER, stdio: 'pipe' },
  );
  const jsPath = path.join(outDir, '4dgs_container.js');
  check('tsc 编译通过', fs.existsSync(jsPath), path.relative(ROOT, jsPath));

  const mod = await import(pathToFileURL(jsPath).href);

  // ---- 2. 用 TS 实现解析 ----
  console.log('\n[2] TS 实现解析容器');
  const buf = fs.readFileSync(file4dgs);
  const container = await mod.parse4DGS(new Uint8Array(buf));
  const h = container.header;
  console.log(`  v${h.versionMajor}.${h.versionMinor} · ${h.numPoints} 点 · shDegree=${h.shDegree}`
    + ` · ${h.sectionCount} sections · ${(buf.length / 1e6).toFixed(2)} MB`);
  check('CRCs 全部通过（parse4DGS 未抛错）', true);
  check('TS 与 Python 的 section 数量一致', container.sections.size === h.sectionCount);

  // ---- 3. 与 Python 摘要逐项比对 ----
  console.log('\n[3] 与 Python 参考实现逐项比对');
  const py = JSON.parse(fs.readFileSync(pySummaryPath, 'utf8'));

  check('文件 sha256 相同', sha256(buf) === py.sha256.file,
    sha256(buf).slice(0, 16));

  // TOC 全字段
  let tocOk = py.sections.length === container.sections.size;
  const tocDiffs = [];
  for (const row of py.sections) {
    const s = container.sections.get(row.fourcc);
    if (!s) { tocOk = false; tocDiffs.push(`${row.fourcc} 缺失`); continue; }
    const same = s.codec === row.codec && s.rawSize === row.raw_size
      && s.storedSize === row.stored_size && s.dataOffset === row.data_offset
      && `0x${s.crc32.toString(16).padStart(8, '0')}` === row.crc32;
    if (!same) { tocOk = false; tocDiffs.push(row.fourcc); }
  }
  check('TOC 每项(codec/raw/stored/offset/crc)相同', tocOk, tocDiffs.join(','));

  // 时间通道字节
  const motionBin = container.toMotionBin();
  const motionSha = sha256(Buffer.from(motionBin));
  check('motion_bin sha256 相同', motionSha === py.sha256.motion_bin, motionSha.slice(0, 16));
  check('motion_bin 长度 = N×12', motionBin.length === h.numPoints * 12, `${motionBin.length} B`);

  // 静态属性原始字节
  const rawSha = {
    pos0: sha256(Buffer.from(container.get('pos0').data)),
    opac: sha256(Buffer.from(container.get('opacity').data)),
    sh: sha256(Buffer.from(container.get('sh').data)),
  };
  check('pos0 原始字节 sha256 相同', rawSha.pos0 === py.sha256.pos0);
  check('opac 原始字节 sha256 相同', rawSha.opac === py.sha256.opac);
  check('sh   原始字节 sha256 相同', rawSha.sh === py.sha256.sh);

  // ---- 4. 数值不变量（容差）----
  console.log('\n[4] 数值不变量（跨语言，容差 0.05）');
  const pos0 = container.float32('pos0');
  const opac = container.float32('opacity');
  const n = h.numPoints;
  const posSum = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    posSum[0] += pos0[i * 3];
    posSum[1] += pos0[i * 3 + 1];
    posSum[2] += pos0[i * 3 + 2];
  }
  let opacSum = 0;
  for (let i = 0; i < n; i++) opacSum += opac[i];

  const near = (a, b, tol = 0.05) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));
  check('pos0 三列和一致',
    [0, 1, 2].every((i) => near(posSum[i], py.invariants.pos0_sum[i])),
    `js=[${posSum.map((v) => v.toFixed(2)).join(',')}] py=[${py.invariants.pos0_sum.join(',')}]`);
  check('opac 和一致', near(opacSum, py.invariants.opac_sum),
    `js=${opacSum.toFixed(2)} py=${py.invariants.opac_sum}`);

  // f16 → f32 手写解包（不依赖 Float16Array，兼容旧浏览器）
  const f16 = container.float16('motion');
  const u16ToF32 = (h16) => {
    const s = (h16 & 0x8000) ? -1 : 1;
    const e = (h16 >> 10) & 0x1f;
    const f = h16 & 0x3ff;
    if (e === 0) return s * f * 2 ** -24;
    if (e === 0x1f) return f ? NaN : s * Infinity;
    return s * (1 + f / 1024) * 2 ** (e - 15);
  };
  let motionAbsMax = 0;
  for (let i = 0; i < f16.length; i++) {
    const v = Math.abs(u16ToF32(f16[i]));
    if (v > motionAbsMax) motionAbsMax = v;
  }
  check('|motion| 最大值一致', near(motionAbsMax, py.invariants.motion_absmax, 1e-3),
    `js=${motionAbsMax.toFixed(4)} py=${py.invariants.motion_absmax}`);

  const mut = container.float16('mu_t');
  let mn = Infinity, mx = -Infinity;
  for (let i = 0; i < mut.length; i++) {
    const v = u16ToF32(mut[i]);
    if (v < mn) mn = v;
    if (v > mx) mx = v;
  }
  check('muT 极值一致',
    near(mn, py.invariants.mu_t_minmax[0], 1e-3) && near(mx, py.invariants.mu_t_minmax[1], 1e-3),
    `js=[${mn.toFixed(3)},${mx.toFixed(3)}] py=[${py.invariants.mu_t_minmax.join(',')}]`);

  const sgt = container.float16('sigma_t');
  const sgtF32 = Array.from(sgt, u16ToF32).sort((a, b) => a - b);
  const med = sgtF32[Math.floor(sgtF32.length / 2)];
  check('sigmaT 中位数一致', near(med, py.invariants.sigma_t_median), `js=${med.toFixed(4)} py=${py.invariants.sigma_t_median}`);

  check('SH 列数一致', container.get('sh').rawSize / (n * 2) === py.invariants.sh_cols,
    `${container.get('sh').rawSize / (n * 2)} 列`);

  // ---- 5. 阴性对照：TS 实现的拒绝能力 ----
  console.log('\n[5] TS 实现阴性对照（篡改必须抛错）');
  const mutate = async (name, fn) => {
    const copy = new Uint8Array(buf);
    fn(copy);
    try {
      await mod.parse4DGS(copy);
      check(name, false, '居然接受了篡改文件');
    } catch (err) {
      check(name, true, `已拒绝：${err.message.slice(0, 80)}`);
    }
  };
  await mutate('翻转 POS0 数据 1 字节', (b) => {
    const pos0Sec = container.get('pos0');
    b[pos0Sec.dataOffset + 100] ^= 0xff;
  });
  await mutate('header.num_points +1', (b) => {
    new DataView(b.buffer).setUint32(8, h.numPoints + 1, true);
  });

  // ---- 收尾 ----
  console.log('\n' + '='.repeat(78));
  fs.rmSync(outDir, { recursive: true, force: true });
  if (failures.length) {
    console.log(`FAILED · ${failures.length} 项：${failures.join(' / ')}`);
    process.exit(1);
  }
  console.log('ALL GREEN · 两份独立实现读同一份 .4dgs 得到完全一致的结果');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
