# Web4D 插件化引擎规范 v1.0

> 日期：2026-11-16 ｜ 定调：用户「规范好 4D 项目，作为插件化引擎，将来融入 web3D，专门渲染动态模型与 4D 高斯动态画面；UI 学习 web3D 前后台」
> 关系：本文件是「融入路线 + 宿主契约 + UI 对齐」的唯一真源；协议细节、安全与选型见 `docs/4DGS插件化与宿主嵌入-v1.0.md`，端口治理见 `docs/单入口端口治理-v1.0.md`。

---

## 0. 结论摘要

| 问题 | 判定 |
|---|---|
| web4D 的插件边界已经有什么 | **协议 v1 全套已就绪**：`PROTOCOL_VERSION=1`、HELLO/ACK、能力协商与校验、错误码、品牌指纹、origin 策略、`<web4d-player>` 自定义元素、零依赖单文件 SDK（`npm run build:sdk` → `dist-sdk/web4d-player.js`） |
| 本轮新增的插件化 P0 | ① `createWeb4dHostPlugin(options)` 参数化宿主插件工厂（任何 Vite 宿主一行接入）；② `GET /web4d-manifest.json` 宿主能力发现端点；③ 修复 middlewareMode 子 Vite 的 24678 HMR 泄漏重载死循环 |
| 融入 web3D 走哪条路 | **三形态并供，首选形态 B**（静态托管进 web3D 现有 FastAPI `/app` 模式，零新增端口）；dev 研发期用形态 A（Vite 插件同源托管） |
| UI 怎么对齐 web3D | token 层对齐（主色 `#3b82f6`、底 `#0a0a18`、玻璃 `rgba(15,15,35,.75)`、圆角体系、Inter/JetBrains Mono 字体栈），**零外链红线不变**（Inter 用本地/系统栈，不引 Google Fonts） |

---

## 1. 引擎插件契约（现状盘点，全部带证据）

契约真源在 `4dgs-viewer/src/embed/`，此为 web4D 对一切宿主的稳定 API 面：

| 契约面 | 现状 | 证据 |
|---|---|---|
| 协议版本 | `PROTOCOL_VERSION = 1`，`isVersionCompatible(v) === (v === 1)`，刻意不宽容解析 | `embed/protocol.ts:32,649-651` |
| 消息表 | Host：hello/ping/frame/seek/playPause/setView/resetView/setRotation/resize/snapshot/dispose；Viewer：helloAck/ready/progress/ack/error/time/stats/warn/disposed；`ACK_REQUIRED` 表标明哪些命令必须回执 | `embed/protocol.ts:138-261,158` |
| 能力协商 | `Capabilities{protocolVersion, viewer, webgpu, native4d, cameraControl, snapshot, formats[7], rotation, originPolicy, brand}` + `validateCapabilities` 白名单过滤（`KNOWN_FORMATS` 不含 glb 是刻意的） | `embed/protocol.ts:378-404,579-598`、`web4d-boot.ts:684-700` |
| 错误面 | `ERROR_CODES` + `describeErrorCode`，宿主可区分失败原因 | `embed/protocol.ts:63-75` |
| 安全 | origin 白名单（`allowedOrigins` / `?hostOrigin=`），未命中即拒收并给出接线提示 | `embed/bridge.ts:57-70,129-134,274`、`host-sdk.ts:175,546-547` |
| 品牌 | `BRAND_ID d642a93e…` 与 `.4dgs` 容器 BRND section 同源，SDK banner 构建期写入 | `embed/protocol.ts:42`、`vite.sdk.config.ts` |
| 接入三档 | A `<web4d-player src=… controls>` 自定义元素；B `Web4DPlayer.create()` 类控制权（idle/connecting/loading/ready/error/disposed 状态机）；C 只要协议（自管 postMessage + 校验函数） | `embed/index.ts` 头注、`web4d-element.ts:90-133`、`host-sdk.ts:53,129` |
| SDK 产物 | 单文件 ESM、零依赖（不引 three/ort），宿主不会因嵌入而体积翻倍 | `vite.sdk.config.ts` 头注 |

**宿主能力发现（本轮 P0 新增）**：`GET /web4d-manifest.json`（5180 同源，任何挂载名下）返回
`{name:"web4d", kind:"engine-host", engineVersion, protocolVersion, mounts{engine,dv,gracia}, endpoints{console,services,engineHome,assetsLab,embedDemo,apiModules}, embed{sdk,sdkDocs,brandNamespace}}`。
字段只增不删，宿主必须容忍未知字段；版本号从 `4dgs-viewer/package.json` 与 `protocol.ts` 现读，不在插件里手写第二份（`frontend/vite/single-entry.ts::buildManifest`）。
判据：静态 S11（`verify/check_single_entry.py`，注入式阴性对照）+ 运行时 E12（`verify/probe_single_entry.cjs`）。

---

## 2. 本轮必须先修的运行时缺陷（P0，已落地）

**middlewareMode 子 Vite 的 24678 HMR 泄漏重载死循环**（v0.9.23 单入口收尾后复现）：

- 现象：`/engine` 页面每 1~2 秒整页重载；宿主日志反复 `WebSocket server error: Port is already in use`。
- 根因链（Vite 7.3.8 源码逐行核实）：
  1. `hmr:false` 不是对象 → `clientInjectionsPlugin` 视为「无 hmr 配置」→ middlewareMode 下客户端被注入 `hmrPort = 24678`（`node_modules/vite/dist/node/chunks/dep-BK3b2jBa.js:47462-47472`）；
  2. 引擎模块用 `?url`/raw 导入 `.wgsl/.ply` 需要 `injectQuery` → `@vite/client` 必然被加载（`dep-BK3b2jBa.js:64560-64575`）；
  3. `hmr:false` 但 `middlewareMode` 时 Vite 仍建独立 ws HTTP server 占 24678（`dep-BK3b2jBa.js:59355-59379`）；
  4. Vite 配置热重启**不会**释放旧 ws 监听（重启不复用 httpServer close 钩子）→ 旧监听 + 新 token → 握手 426 → vite client「connection lost → waitForSuccessfulPing」 ping 到同端口的 426 响应即认为恢复 → `location.reload()` 死循环。
- 修法（`frontend/vite/single-entry.ts`）：① 子 Vite `server.ws: false`——彻底不建 ws server，客户端连接被拒后静默等待，页面稳定；② `configureServer` 开头显式 `await stale.close()` 旧子 Vite，杜绝跨重启实例泄漏。
- 判据：E10/E12/E11 复跑 12/12 两次稳定；E10/E11 把「24678 回环 HMR 探测失败」列为已知良性（回环地址、无产品依赖、生产构建无此代码），其余接线异常仍然必红。
- 附带修复：`verify/probe_assets_lab.cjs` V5 原用两个 600ms 固定窗口读时钟，无头 SwiftShader RAF 仅 ~5fps，可能两次读数都落在首次 UI 刷新前（实测同一页面时钟正常推进到 1.40/3.42s）→ 改为「先等时钟脱离初始值（≤8s）再量推进」，不放松判据本身。

---

## 3. 融入 web3D 的三种形态（基于 web3D 实测取证）

web3D 侧现状（Explore 取证，2026-11-16）：前端 React 18 + Vite 8（`src/web-frontend`），前台暗色玻璃拟态自研 token（`src/web-frontend/src/styles/design-tokens.css`），后台 AntD 5 亮色紫（`admin/core/config/theme.ts`，#667eea）；引擎托管走 **8000 FastAPI `/app` 静态目录**（`backend/app/main.py:723`，`FixedMimeStaticFiles` 修 MIME），嵌入走 **iframe + URL query + 字符串消息**（`src/components/3d/PlaycanvasViewer.tsx`：出站 frame/pause/play，入站 viewer-loaded / `camera-saved:{json}` / `thumbnail-data:{base64}`）；菜单数据驱动（`nav_menus` 表 + `admin/core/menu/registry.ts` componentRegistry）。

| 形态 | 做法 | 适用 | 端口 |
|---|---|---|---|
| **A 同源 Vite 插件托管** | web3D 的 web-frontend `vite.config.ts` 加 `createWeb4dHostPlugin({ projectRoot: <web4D 副本根> })`，挂载名可换避免撞路由 | dev/研发期联调 | 0 新增（并入宿主端口） |
| **B 静态托管（首选）** | `4dgs-viewer` 构建产物 + `dist-sdk/web4d-player.js` + `.onnx/.4dgs` 资产，放进 web3D `backend/static/app/web4d/`，经其 `/app` 静态宿主 + FixedMimeStaticFiles 提供；宿主页 iframe 指 `/app/web4d/index.html?embed=1&asset=…` | 部署期，**与 web3D 现有 supersplat/viewer 托管模式完全同构** | 0 新增 |
| **C SDK 深度集成** | web3D `npm i` 后用 `Web4DPlayer` 类或 `<web4d-player>`，写一个 `Web4DEngineAdapter`（仿 PlaycanvasViewer 的位置）把 web3D 的 `viewer-loaded/camera-saved/thumbnail-data` 映射到协议 v1 的 `hello/seek/snapshot`；camera 字段结构（p/a/d/f）在适配器内换算，不强行改协议 | 需要 4D 时间轴与双轴时钟联动时 | 0 新增 |

**选型结论**：B 先落地（成本低、同构、零端口）；需要双轴时钟联动时再升 C；A 只在两个仓库都在本机 dev 时用于联调。三形态共享同一协议真源，切换不换协议。

**纪律**：融入期间 web4D 仓库自己的 5180/8001 保持不变（本机研发）；融入 web3D 后由宿主托管，web4D 不要求 web3D 开任何新端口，也不碰 web3D 的 3001/5173/8000。零外网硬约束随契约带走（SDK/postMessage 本地、遥测已收敛）。

---

## 4. UI 对齐 web3D（分阶段，只动布局与视觉，禁改逻辑）

**web3D 设计 token（真源 `design-tokens.css`，全部已核）**：主色 `#3b82f6`(L11)、强调 `#06b6d4`(L17)、高亮 `#8b5cf6`(L22)；暗底 `#0a0a18`(L37)、玻璃 `rgba(15,15,35,0.75)`(L43)；边框 `rgba(255,255,255,0.08)`/hover 0.15(L54-55)；阴影 `0 4px 20px rgba(0,0,0,0.3)`+glow(L64-65)；圆角 6/8/12/16(L69-72)；字体 Inter + JetBrains Mono(L7)。后台独立亮色紫 `#667eea`、radius 6（`theme.ts:11,29`）。

**web4D 现状**：宿主控制台已是暗色玻璃拟态（`frontend/src/index.css`：`#1A2235→#0A0E17` 径向底、`.glass`、`.neon-text` 三色渐变 `#22d3ee/#3b82f6/#8b5cf6`、radius 16）；AppLayout 侧栏分组 + 折叠 + 单入口文案已就位。

| 阶段 | 内容 | 验收 |
|---|---|---|
| P1 token 对齐 | `frontend/src/index.css` 的色板/圆角/阴影换成 web3D design-tokens 值（主色 #22d3ee→#3b82f6、底 #0A0E17→#0a0a18、玻璃底色对齐 0.75）；字体栈对齐 Inter 观感——**用系统字体栈近似或本地字体文件，绝不引 Google Fonts**（断网红线，`check_host_ui.cjs` H6 锁 foreign=0） | 截图对照 + H6 仍绿 + `tsc` 0 |
| P2 组件风格对齐 | 卡片/页签/表格间距与圆角按 web3D 圆角体系（6/8/12/16 分级替代统一 16）；Dashboard 海报墙卡片对齐 `GaussianCard` 观感；ServiceMap 状态卡对齐后台卡片风格 | `check_host_ui.cjs` 8/8 + 视觉截图审计 |
| P3（可选）后台双主题 | 若 web4D 控制台要拆「前台展示 + 后台管理」双主题，再引 AntD 并复用 web3D theme.ts 的亮紫 token；当前单页控制台**不做**，避免为对齐而引入组件库膨胀 | 独立 PR |

**禁改清单**：Player 双轴时钟/渲染源切换逻辑、embed 协议、endpoints.ts 真源、菜单信息架构（本轮已按操作逻辑分组）。UI 对齐只动 `index.css` token 与组件 className，零逻辑改动。

---

## 5. 路线图与验收

| 阶段 | 内容 | 状态 |
|---|---|---|
| P0 | 宿主插件工厂 + manifest 发现 + 24678 修复 + 判据（S11/E12/V5 修正） | ✅ 本轮 |
| P1 | web3D 侧形态 B 落地试点（backend/static/app/web4d + 一个 viewer 页）+ web4D token 对齐 | 待做（动 web3D 需用户拍板） |
| P2 | `Web4DEngineAdapter`（形态 C）：camera-saved ↔ setView、thumbnail-data ↔ snapshot、frame ↔ frame 映射；多实例压测 | 待做 |
| P3 | IntersectionObserver 自动暂停 / poster 属性（插件化文档 §8 P1 清单） | 待做 |

**复现命令**：

```bash
# P0 判据
python verify/check_single_entry.py            # 11/11（S11=工厂+manifest，含阴性对照）
NODE_PATH="D:/HBuilderProjects/web3D/node_modules" node verify/probe_single_entry.cjs   # 12/12（E12=manifest）
python verify/check_bat_lint.py                # 29/29
curl http://127.0.0.1:5180/web4d-manifest.json

# 重启 web4D 栈（修 24678 泄漏后必须整栈重启一次）
node tools/dev-server.mjs --no-open
```

**边界与诚实声明**：本机为无头 SwiftShader 验证，真实 WebGPU 渲染与 UI 观感需桌面 Chrome 人工确认；形态 B/C 涉及 web3D 仓库改动，动工前需用户确认范围；`engineVersion=0.1.0` 来自 `4dgs-viewer/package.json`（版本号偏旧，与台账 v0.9.x 是两套口径，后续统一）。
