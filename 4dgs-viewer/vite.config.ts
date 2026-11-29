import { defineConfig } from 'vite';
import path from 'path';

// 本工程默认【不单独监听端口】：frontend/vite/single-entry.ts 以 middlewareMode
// 子 Vite 把源码挂在 :5180 的 /engine 下实时编译。
// 这里保留显式 port 只是为了「有人手动在 4dgs-viewer 里跑 npm run dev」时不落到
// Vite 默认的 5173（web3D 的段）—— 绝不能再写 3001，那个端口已被 web3D 占用。
export default defineConfig({
  server: { port: 5180, host: '127.0.0.1' },
  publicDir: 'public',
  assetsInclude: ['**/*.wgsl', '**/*.ply'],
  resolve: {
    alias: { '@': path.resolve(__dirname, './src') },
  },
  build: {
    rollupOptions: {
      // 多页入口：主渲染器 + 本地合规资产实验室（独立 canvas，零入侵主渲染路径）
      input: {
        main: path.resolve(__dirname, 'index.html'),
        assetsLab: path.resolve(__dirname, 'assets-lab.html'),
      },
    },
  },
});
