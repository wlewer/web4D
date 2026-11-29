/**
 * PoC：在宿主 Vite(5.x) 进程内，用 middlewareMode 挂载 4dgs-viewer 的源码，
 * 验证「不额外监听端口也能编译引擎 TS/WGSL」。
 * 仅做能力验证，不写任何产品文件。
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(process.cwd(), '..', '4dgs-viewer');
console.log('engine root =', ROOT);

const viteMod = await import(pathToFileURL(
  path.resolve(process.cwd(), 'node_modules/vite/dist/node/index.js')
).href);
console.log('vite loaded:', typeof viteMod.createServer);

const sub = await viteMod.createServer({
  root: ROOT,
  configFile: false,
  base: '/engine/',
  appType: 'custom',
  server: { middlewareMode: true, hmr: false, watch: null },
  assetsInclude: ['**/*.wgsl', '**/*.ply'],
  resolve: { alias: { '@': path.join(ROOT, 'src') } },
  logLevel: 'warn',
});

const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const out = await sub.transformIndexHtml('/engine/', html);
const scripts = [...out.matchAll(/<script[^>]*src="([^"]+)"/g)].map(m => m[1]);
console.log('injected scripts =', JSON.stringify(scripts));

for (const id of ['/src/main.ts', '/engine/src/main.ts', '/src/web4d-boot.ts']) {
  try {
    const r = await sub.transformRequest(id);
    console.log('transform', id, '->', r ? `${r.code.length} bytes` : 'NULL');
  } catch (e) {
    console.log('transform', id, '-> ERROR', String(e.message).slice(0, 160));
  }
}

// publicDir 静态资源是否可由子中间件提供
const files = ['models/compliant/MANIFEST.json', 'models/onnx_dummy.onnx'];
for (const f of files) {
  console.log('public', f, fs.existsSync(path.join(ROOT, 'public', f)));
}

await sub.close();
console.log('POC_DONE');
