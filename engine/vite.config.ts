import { defineConfig } from 'vite';
import path from 'path';

// 单入口 dev：frontend/vite/single-entry.ts 以 middlewareMode 把本工程挂在 :5180/engine。
// 独立 build：
//   npm run build                → dist/（本机静态，public/ 全量，含模型）
//   WEB4D_BUNDLE=1 npm run build → dist-bundle/，base=/app/web4d/，
//   不复制 public/models（12GB）；embed 静态文件由 scripts/build-engine-bundle.mjs 后拷贝。
const BUNDLE = process.env.WEB4D_BUNDLE === '1';
const BUNDLE_BASE = process.env.WEB4D_BASE || '/app/web4d/';

export default defineConfig({
  base: BUNDLE ? BUNDLE_BASE : '/',
  server: { port: 5180, host: '127.0.0.1' },
  publicDir: BUNDLE ? false : 'public',
  assetsInclude: ['**/*.wgsl', '**/*.ply'],
  resolve: {
    alias: { '@': path.resolve(__dirname, './src') },
  },
  build: {
    outDir: BUNDLE ? 'dist-bundle' : 'dist',
    emptyOutDir: true,
    rollupOptions: {
      // 多页入口：主渲染器 + 本地合规资产实验室（独立 canvas，零入侵主渲染路径）
      input: {
        main: path.resolve(__dirname, 'index.html'),
        assetsLab: path.resolve(__dirname, 'assets-lab.html'),
      },
    },
  },
});
