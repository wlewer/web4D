import { defineConfig } from 'vite';
import path from 'path';

/**
 * 嵌入 SDK 的独立构建（`npm run build:sdk`）。
 *
 * 为什么要单独一份 config：播放器本体是 `index.html` + 一堆 vendor 模块的多入口应用，
 * 用默认的 `vite build` 打出来的是一个「站点」；而宿主系统要的是**一个可以被 import
 * 的 ESM 文件**。两者产物形态不同，混在一个 config 里会互相拖累（app 构建会带上
 * 整个 three/ort 依赖树，SDK 只需要自己的几 KB）。
 *
 * 约束：
 *   - `formats: ['es']` —— 不产 UMD/IIFE。现代宿主（Vite/Next/Nuxt/uni-app H5）都吃 ESM；
 *     强行产 CJS 会让 `import.meta` 失效，反而更难用。
 *   - `external: []` / 零依赖 —— SDK 只用 DOM + postMessage，不引 three、不引 gl-matrix。
 *     这是「宿主愿意装它」的前提：不能因为嵌个播放器就把宿主的打包体积翻倍。
 */
export default defineConfig({
  // 关键：lib 构建默认也会把 public/ 整个拷进产物目录。
  // 我们的 public/models 有 794 MB，不关掉这一步 dist-sdk 会变成一堆模型文件的副本，
  // 而 SDK 需要的只是那一个 .js。
  publicDir: false,
  build: {
    outDir: 'dist-sdk',
    emptyOutDir: true,
    target: 'es2022',
    minify: false,
    sourcemap: true,
    lib: {
      entry: path.resolve(__dirname, 'src/embed/index.ts'),
      formats: ['es'],
      fileName: () => 'web4d-player.js',
    },
    rollupOptions: {
      // 明确不外部化任何包：SDK 必须是自包含的单文件
      external: [],
    },
  },
});
