import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";
import { singleEntryPlugin } from "./vite/single-entry";

// web4D 后端固定 8001（tools/dev-server.mjs 的独立栈），默认就指它。
// 端口红线：绝不指 8000 —— 那是同机 web3D 的端口，指过去会串库、且本机常常没服务，
// 导致 /api 全部 500、总览/技术台账/管线看板整片空白（2026-11-16 实拍取证）。
// 只有显式部署到别的后端时才用 VITE_PROXY_TARGET 覆盖，避免误连其他项目。
const proxyTarget = process.env.VITE_PROXY_TARGET ?? "http://127.0.0.1:8001";

// 单入口：:5180 是 web4D 唯一对外端口。原先的 :3001/:3002/:3003 已由
// ./vite/single-entry.ts 在本进程内托管为 /engine /dv /gracia，不再监听端口。
// 默认端口绝不能回到 5173 —— 那是 web3D 的段，手动 npm run dev 会直接撞车。
export default defineConfig({
  plugins: [react(), singleEntryPlugin()],
  resolve: {
    alias: { "@": path.resolve(__dirname, "src") },
  },
  server: {
    host: "127.0.0.1",
    port: 5180,
    strictPort: true,
    allowedHosts: true,
    proxy: {
      "/api": {
        target: proxyTarget,
        changeOrigin: true,
      },
      // 生成的 .4dv manifest 与帧由后端 /outputs 静态目录提供，开发环境同样代理
      "/outputs": {
        target: proxyTarget,
        changeOrigin: true,
      },
    },
  },
});
