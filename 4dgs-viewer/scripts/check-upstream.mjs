#!/usr/bin/env node
/**
 * check-upstream.mjs —— 上游跟踪体检
 *
 * 一次跑出两件事：
 *   ① 上游有没有新版（vendors/Visionary 的 origin/main 相对锚点 commit 落后多少）
 *   ② 我们的拷贝相对上游改了什么（4dgs-viewer/src vs vendors/Visionary/src）
 *
 * 用法：
 *   cd 4dgs-viewer && node scripts/check-upstream.mjs [--fetch]
 *   --fetch  先 git fetch 再比较（需网络）
 */
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const VIEWER = resolve(HERE, '..');
const ROOT = resolve(VIEWER, '..');
const VENDOR = resolve(ROOT, 'vendors/Visionary');
const UPSTREAM_MD = resolve(VIEWER, 'src/UPSTREAM.md');

const sh = (cmd, cwd, allowFail = false) => {
  try {
    return execSync(cmd, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch (e) {
    // grep / diff 用退出码 1 表达「有结果但非全匹配」，这不是错误，stdout 才是有效输出
    if (allowFail) {
      const out = e.stdout ? String(e.stdout).trim() : '';
      return out || null;
    }
    throw e;
  }
};

const line = (c = '─') => c.repeat(58);

function readAnchor() {
  if (!existsSync(UPSTREAM_MD)) return null;
  const m = readFileSync(UPSTREAM_MD, 'utf8').match(/`([0-9a-f]{7,40})`/);
  return m ? m[1] : null;
}

function reportUpstream(doFetch) {
  console.log('\n【1】上游版本');
  if (!existsSync(resolve(VENDOR, '.git'))) {
    console.log('  ✗ 未找到 vendors/Visionary（不是 git 克隆）');
    return;
  }
  if (doFetch) {
    process.stdout.write('  正在 fetch origin … ');
    sh('git fetch origin --quiet', VENDOR, true);
    console.log('完成');
  }
  const anchor = readAnchor();
  const current = sh('git rev-parse --short HEAD', VENDOR);
  const remoteRef = sh('git rev-parse --short origin/main', VENDOR, true);
  const currentDate = sh('git log -1 --format=%ad --date=short', VENDOR);
  const remoteDate = remoteRef
    ? sh(`git log -1 --format=%ad --date=short ${remoteRef}`, VENDOR, true)
    : null;
  const remoteMsg = remoteRef
    ? sh(`git log -1 --format=%s ${remoteRef}`, VENDOR, true)
    : null;

  console.log(`  UPSTREAM.md 锚点 : ${anchor ?? '(未记录)'}`);
  console.log(`  本地克隆 HEAD    : ${current} (${currentDate})`);
  console.log(`  origin/main      : ${remoteRef ? `${remoteRef} (${remoteDate})` : '(未 fetch)'}`);
  if (remoteMsg) console.log(`  最新提交说明     : ${remoteMsg}`);

  if (remoteRef && anchor && remoteRef !== anchor) {
    const behind = sh(
      `git rev-list --count ${anchor}..${remoteRef}`,
      VENDOR,
      true
    );
    console.log(`\n  ⚠ 落后上游 ${behind ?? '?'} 个 commit —— 先看 git diff，再按 UPSTREAM.md §3 重放改动`);
  } else if (remoteRef && anchor) {
    console.log('\n  ✓ 与锚点一致');
  }
}

function walk(dir, base = dir, out = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const full = resolve(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === 'node_modules' || e.name === '.git' || e.name === 'ort') continue;
      walk(full, base, out);
    } else if (/\.(ts|js|wgsl|glsl|json|html|css)$/.test(e.name)) {
      out.push({ rel: full.slice(base.length + 1).replace(/\\/g, '/'), full });
    }
  }
  return out;
}

const sha = (p) => createHash('sha1').update(readFileSync(p)).digest('hex').slice(0, 12);

function reportLocalDiff() {
  console.log('\n【2】我们的改动（4dgs-viewer/src vs vendors/Visionary/src）');
  const srcA = resolve(VIEWER, 'src');
  const srcB = resolve(VENDOR, 'src');
  if (!existsSync(srcB)) {
    console.log('  ✗ 缺少参照源 vendors/Visionary/src，跳过');
    return;
  }
  const mapA = new Map(walk(srcA).map((f) => [f.rel, sha(f.full)]));
  const mapB = new Map(walk(srcB).map((f) => [f.rel, sha(f.full)]));

  const onlyOurs = [...mapA.keys()].filter((k) => !mapB.has(k)).sort();
  const onlyUpstream = [...mapB.keys()].filter((k) => !mapA.has(k)).sort();
  const changed = [...mapA.keys()].filter((k) => mapB.has(k) && mapA.get(k) !== mapB.get(k)).sort();

  console.log(`  文件数：我们 ${mapA.size} / 上游 ${mapB.size}`);
  if (onlyOurs.length) {
    console.log(`  仅我们有的（${onlyOurs.length}）：`);
    onlyOurs.forEach((f) => console.log(`    + ${f}`));
  }
  if (changed.length) {
    console.log(`  两边都有但已修改（${changed.length}）：`);
    changed.forEach((f) => console.log(`    ~ ${f}`));
  }
  if (onlyUpstream.length) {
    console.log(`  仅上游有的（${onlyUpstream.length}）—— 若为非新增文件说明漏拷：`);
    onlyUpstream.forEach((f) => console.log(`    - ${f}`));
  }
  if (!onlyOurs.length && !changed.length && !onlyUpstream.length) {
    console.log('  ✓ 完全一致');
  }
  console.log('\n  上面每一项都必须出现在 UPSTREAM.md §2 改动清单里，否则补录。');
}

function reportLicenses() {
  console.log('\n【3】许可证红线自检');
  const forbidden = ['FreeTimeGsVanilla', 'FreeTimeGS', '4DGT'];
  const hits = [];
  for (const dir of ['4dgs-viewer/src', 'frontend/src']) {
    for (const kw of forbidden) {
      const r = sh(`grep -rn "${kw}" "${resolve(ROOT, dir)}" 2>/dev/null`, ROOT, true);
      if (r) hits.push({ dir, kw, r });
    }
  }
  if (!hits.length) {
    console.log('  ✓ 未发现 AGPL(FreeTimeGS) / NC(4DGT) 代码进入产物目录');
  } else {
    for (const h of hits) {
      console.log(`  🔴 ${h.dir} 出现 "${h.kw}"：`);
      h.r.split('\n').slice(0, 3).forEach((l) => console.log(`     ${l}`));
    }
  }
}

console.log(line('═'));
console.log('web4D 上游体检');
console.log(line('═'));
reportUpstream(process.argv.includes('--fetch'));
reportLocalDiff();
reportLicenses();
console.log('\n' + line('═'));
