import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";

// 后端代理目标可用环境变量覆盖（默认 8000）：
// 端口被其他项目占用时，启动前端前设 VITE_PROXY_TARGET=http://127.0.0.1:8001 即可，无需改配置。
const proxyTarget = process.env.VITE_PROXY_TARGET ?? "http://127.0.0.1:8000";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { "@": path.resolve(__dirname, "src") },
  },
  server: {
    host: "0.0.0.0",
    port: 5173,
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
