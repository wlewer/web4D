/**
 * web4D 端点唯一真源 —— 浏览器侧与 :5180 服务端插件共用同一份常量，避免两边漂移。
 *
 * 对外只有一个地址：http://127.0.0.1:5180
 * 原先的 :3001 / :3002 / :3003 已由 5180 进程内托管为 /engine /dv /gracia，
 * UI、文档、运行时都不再出现裸端口；:8001 只作内部 API，由 /api 代理访问。
 */
export const MOUNTS = {
  engine: "/engine",
  dv: "/dv",
  gracia: "/gracia",
} as const;

/** 当前控制台 origin；同源 iframe 的 postMessage 校验也用它。
 *  不直接用 window：同一常量模块也会被 vite 插件（Node 项目、无 DOM lib）导入。 */
export const CONSOLE_ORIGIN =
  (globalThis as { location?: { origin?: string } }).location?.origin ?? "http://127.0.0.1:5180";

/** 自研 WebGPU 4DGS 引擎（原 :3001） */
export const ENGINE_HOME = `${MOUNTS.engine}/`;

/** 本地合规资产实验室（原 :3001/assets-lab.html） */
export const LAB_URL = `${MOUNTS.engine}/assets-lab.html`;

/** 4DGS 作品墙（资产实验室第④页签）：左侧菜单直达，卡片网格 + 点开全屏 + 右侧 rail */
export const WALL_URL = `${LAB_URL}#wall`;

/** 4DV 原厂播放器镜像（原 :3002），autostart=1 自动进入真 3DGS */
// 原厂 viewer 用 location.pathname 首段推导场景名：必须挂在根 /viewer/<case>，
// 挂 /dv/viewer/<case> 会被解析成 "dv"，demo 永远停在拖拽页（2026-11-18 取证）。
export const dvEmbedUrl = (scene: "rocket" | "wedding"): string =>
  `/viewer/${scene}?nowheel&lang=en&showdemo=4dv&autostart=1`;

/** Gracia 原厂神经体渲染镜像（原 :3003） */
export const GRACIA_URL = `${MOUNTS.gracia}/`;

/** 内嵌引擎回执的 origin 白名单（同源） */
export const GS_ORIGIN = CONSOLE_ORIGIN;
