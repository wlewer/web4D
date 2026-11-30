#!/usr/bin/env node
/**
 * 构建可交付的 4D 引擎包（web3D `backend/static/web4d-<version>/` 契约）。
 *
 * 产物：engine/dist-bundle/
 *   index.html / assets-lab.html / assets/**（js/wasm/css）
 *   embed/web4d-player.js、embed/host.html（宿主 SDK）
 *   manifest.json（版本、提交、协议版本、逐文件 sha256）
 *
 * 约定：**不含 models/**（12GB 资产由宿主按 /static-models 或 ?asset= 注入）。
 *
 * 用法：
 *   node scripts/build-engine-bundle.mjs
 *   WEB4D_VERSION=0.9.43 WEB4D_BASE=/app/web4d/ node scripts/build-engine-bundle.mjs
 *   node scripts/build-engine-bundle.mjs --to D:/HBuilderProjects/web3D/backend/static/web4d-0.9.43
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const ENGINE = path.join(ROOT, 'engine');
const OUT = path.join(ENGINE, 'dist-bundle');
const pkg = JSON.parse(readFileSync(path.join(ENGINE, 'package.json'), 'utf8'));
const version = process.env.WEB4D_VERSION || pkg.version;
const base = process.env.WEB4D_BASE || '/app/web4d/';
const args = process.argv.slice(2);
const toIdx = args.indexOf('--to');
const copyTo = toIdx >= 0 ? path.resolve(args[toIdx + 1]) : null;

if (copyTo && !copyTo.includes('web3D')) {
  console.error(`[bundle] --to 目标不在 web3D 下，拒绝写入：${copyTo}`);
  process.exit(2);
}

const commit = (() => {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
})();
const dirty = (() => {
  try {
    return execFileSync('git', ['status', '--porcelain'], { cwd: ROOT, encoding: 'utf8' }).trim().length > 0;
  } catch {
    return true;
  }
})();
const protocolVersion = (() => {
  const p = path.join(ENGINE, 'src/embed/protocol.ts');
  const m = readFileSync(p, 'utf8').match(/PROTOCOL_VERSION\s*=\s*(\d+)/);
  return m ? Number(m[1]) : null;
})();

console.log(`[bundle] engine ${version} @ ${commit}${dirty ? ' (dirty)' : ''} base=${base}`);
rmSync(OUT, { recursive: true, force: true });
// Windows 上系统 TEMP 常被杀软/并发句柄占用，esbuild 删临时文件会 EPERM；固定到仓库内临时目录
const TMP = path.join(ROOT, 'verify/out/tmp/esbuild');
mkdirSync(TMP, { recursive: true });
execFileSync(process.execPath, [path.join(ENGINE, 'node_modules/vite/bin/vite.js'), 'build'], {
  cwd: ENGINE,
  stdio: 'inherit',
  env: { ...process.env, WEB4D_BUNDLE: '1', WEB4D_BASE: base, TMP, TEMP: TMP, TMPDIR: TMP },
});

// publicDir 在打包模式关闭，embed SDK / 宿主样例单独拷贝
cpSync(path.join(ENGINE, 'public/embed'), path.join(OUT, 'embed'), { recursive: true });
cpSync(path.join(ENGINE, 'public/embed-mock.html'), path.join(OUT, 'embed-mock.html'));
// ORT 运行时装 loader：生产环境按 <base>/ort/ 找 mjs+wasm（src/ort 为唯一真源）
cpSync(path.join(ENGINE, 'src/ort'), path.join(OUT, 'ort'), { recursive: true });

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

const files = walk(OUT)
  .map((p) => {
    const rel = path.relative(OUT, p).split(path.sep).join('/');
    const buf = readFileSync(p);
    return { path: `./${rel}`, bytes: buf.length, sha256: createHash('sha256').update(buf).digest('hex') };
  })
  .sort((a, b) => a.path.localeCompare(b.path));

const manifest = {
  schema: 1,
  name: 'web4d-engine',
  version,
  commit,
  dirty,
  builtAt: new Date().toISOString(),
  base,
  protocolVersion,
  entries: { viewer: './index.html', lab: './assets-lab.html' },
  embed: { sdk: './embed/web4d-player.js', host: './embed/host.html' },
  excludes: ['models/**（由宿主注入；本机 dev 走 /engine/models，web3D 走 /static-models 或 ?asset=）'],
  files,
};
writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

const total = files.reduce((n, f) => n + f.bytes, 0);
console.log(`[bundle] ${files.length} files · ${(total / 1048576).toFixed(1)} MiB → ${OUT}`);
for (const key of ['index.html', 'assets-lab.html', 'embed/web4d-player.js', 'embed/host.html', 'ort/ort-wasm-simd-threaded.jsep.mjs', 'ort/ort-wasm-simd-threaded.jsep.wasm']) {
  if (!existsSync(path.join(OUT, key))) {
    console.error(`[bundle] 缺少契约文件：${key}`);
    process.exit(1);
  }
}

if (copyTo) {
  rmSync(copyTo, { recursive: true, force: true });
  cpSync(OUT, copyTo, { recursive: true });
  console.log(`[bundle] 已写入 ${copyTo}`);
}
