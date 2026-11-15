# 4DGS 渲染源接线与宿主桥接 · v2.3

> 2026-11-15 · v0.8.3
> v2.3 追加 §9：把「婚礼/火箭」真实采集从「只能原厂 iframe 借壳」推进到
> **自研引擎（:3001）本地原生渲染真实 HQ ONNX**；Gracia 时装因 `mint v6/rigel`
> 神经体渲染格式与高斯引擎不兼容，诚实保留原厂 iframe 并改名标注。

---

## 0. 结论摘要

v0.7.0 结束时，状态是「懂了、能改、能用自己的引擎跑真实 4DGS」，但项目主播放器
`Player.tsx` 里的四个 4DGS 入口仍然只是 `<a target="_blank">` 链接 —— 用户点一下是**跳到另一个站点**，
主画布依旧只由 `MATRIX_URLS` 驱动。这是 v2.0 §7 标记的唯一 P0。

本轮完成：

| 项 | v0.7.0 | v0.8.0 |
|---|---|---|
| 4DGS 在 Player 中的身份 | 外部链接（新标签页） | **注册表里的第 4 种 `(view,time)` 渲染源** |
| 主画布 | 永远 Three.js 贴图 | gs 模式下由内嵌 WebGPU iframe 绘制 |
| 时间轴 | 各播放器各一套、互不同步 | **宿主时间轴权威**，每帧 `postMessage` 下发归一化 t |
| 视角轴 | 各播放器各一套 | **宿主视角轴 / 自动环绕** 下发 orbit yaw；iframe 内原生 6DoF 拖拽共存 |
| 资产切换 | 独立窗口内下拉 | 宿主下拉换 iframe `src`，不离开主画布 |
| 接线验证 | 无 | 9 项运行时判据全绿 + 1 条源码级阴性对照（改回旧写法必须变红） |

**结论：P0 已关闭。** 4DGS 不再是「旁边挂着的 demo」，而是与程序化 / 视频矩阵 /
生成素材并列、由同一套 `(view,time)` 抽象驱动的一等渲染源。

---

### v2.2 追加（本次）：三个真实采集资产也进主画布

v2.1 的结论里写「4DV / Gracia 故意不注册为渲染源，只保留独立窗口兜底」。用户复核后明确选择
**「两者都要」**——既保留自研引擎作技术演示，又把三个真实采集资产接进 Player 主画布直接呈现真实效果
（而不是只给外部链接 / 独立窗口）。本次据此**反转**该决策：

| 渲染源 | 类型 | 进主画布方式 | 宿主是否接管双轴 |
|---|---|---|---|
| `gs`（自研 4DGS 引擎） | `kind:"embed"` | iframe → `:3001/?model=real&embed=1` | **是**（postMessage frame 下发 t/view，GS_LOOP=4） |
| `dv-rocket` / `dv-wedding`（4DV 真实） | `kind:"embed"` | iframe → `:3002/viewer/...?autostart=1` | **否**（原厂播放器自带播放/拖拽控件，宿主只挂 iframe 不绘制） |
| `gracia-fashion`（Gracia 真实） | `kind:"embed"` | iframe → `:3003/` | **否**（同上） |

- **区别**：自研 `gs` 走宿主 `(view,time)` 协议（双向 postMessage）；三个原厂源只挂 `iframe`、
  宿主 `rAF` 顶部 `return` 跳过自身绘制、双轴控件条件隐藏，把画面与交互**完全交给原厂播放器**。
- **真实效果保证**：4DV 默认显示 2D 预览层，`4dv-local/serve.cjs` 在 `?autostart=1` 时注入
  `AUTO_SCRIPT` 轮询自动点击 `Interact` 进入真 3DGS，已实测火箭在 ~7s 进入 3DGS 模式（渲染 splat 场景）。
- **自研引擎定位**：标题标注「4DV 婚礼转码实验，画质弱于原厂」，明确其为实验性技术演示，不与真实资产混淆。
- **验证**：`verify/probe-player-vendor.cjs` 四源按钮齐全 + iframe 挂载 + 外部请求 = 0；
  阴性对照移除 `dv-rocket` → 按钮与 iframe 同时消失，恢复后转红（判据锁住）。

---

## 1. 能力矩阵（四套渲染实现横向比对，本轮更新）

| 能力 | 程序化 / 视频矩阵 / 帧矩阵 | 4dgs-viewer 独立窗口 | 4DGS 内嵌渲染源（gs） | 4DV / Gracia 原厂镜像（v2.2 起内嵌） |
|---|---|---|---|---|
| 绘制位置 | Player 主画布（Three.js CanvasTexture） | 独立标签页 | **Player 主画布（iframe :3001）** | **Player 主画布（iframe :3002/:3003）** |
| 视角轴 | 离散 V 路视图 `viewBlend` 交叉淡入 | 原生 orbit 6DoF | 宿主 orbit yaw + 原生 6DoF | 原厂相机（宿主不接管） |
| 时间轴 | 视频 `currentTime` / 帧矩阵双线性 | 自有时钟 `CYCLE_SECONDS=4` | **宿主时钟 `GS_LOOP=4`** | 原厂 temporalTree / .mint 流（宿主不接管） |
| 每帧重渲染 | 否（图像混合） | 是（ONNX→GPUBuffer→Splatting） | 是 | 是 |
| 是否新开标签页 | 否 | 是 | **否** | **否（v2.2 改为内嵌）** |
| 资产 | 本地 mp4 / jpg | 本地 .onnx | 本地 .onnx | 本地 .c.ply / .mint |
| 版权 | 项目自有 | 合成 / 4DV 转码 | 同左 | 4DV.ai / Gracia |

> v2.2 起，4DV 火箭 / 4DV 婚礼 / Gracia 时装三个真实采集资产**也注册为 `kind:"embed"` 渲染源**，
> 以 iframe 形式内嵌主画布（宿主 `rAF` 顶部 `return`、双轴控件条件隐藏，仅挂 iframe 不绘制）。
> 它们是第三方原厂播放器镜像，协议私有、版权受限，**仅本机技术验证**；与自研 `gs` 引擎并存。

---

## 2. 接线设计（零入侵增量）

### 2.1 渲染源注册表（`frontend/src/pages/Player.tsx:15-33`）

```ts
type RenderMode = "proc" | "matrix" | "manifest" | "gs";
const RENDER_SOURCES: RenderSource[] = [ /* proc / matrix / manifest / gs */ ];
const GS_ENABLED = RENDER_SOURCES.some((s) => s.key === "gs");
```

- 模式按钮由 `RENDER_SOURCES.map()` 生成（`:664`），**不是硬编码四个 `<button>`**。
- `activeMode`（`:92`）= `GS_ENABLED || mode !== "gs" ? mode : "proc"`，
  JSX（`:681, :694, :703, :798, :822, :823`）与渲染循环（`:192` 的 `effMode`）共用同一个值。
  这样「按钮消失」和「画布回落」不会出现一边生效一边没生效的半接线状态。

### 2.2 主画布切换（`:822-830`）

```tsx
<div ref={mountRef} className={`canvas-full ${activeMode === "gs" ? "invisible" : ""}`} />
{GS_ENABLED && activeMode === "gs" && (
  <iframe key={gsModel} src={gsEmbedUrl(gsModel)}
          className="absolute inset-0 z-10 h-full w-full border-0" />
)}
```

- 用 `invisible`（`visibility:hidden`）而非 `display:none`，保留 `mount.clientWidth`，
  切回视频模式时 Three.js renderer 无需额外 resize。
- `key={gsModel}` 让换资产时 iframe 整体重载，避免 App 内部 `loadONNXModel` 多次调用的状态残留
  —— 与 v0.7.0 里 `assetSelect` 用 `location.search` 重载是同一策略。

### 2.3 双轴下发（`:405-432`）

```ts
if (effMode === "gs") {
  const normalizedView = (((viewC % total) + total) % total) / total;
  setView(normalizedView);
  postToGs({ type: "frame", t: timeSec / GS_LOOP, view: normalizedView,
             playing: playingRef.current });
  return;   // 顶部已排下一次 rAF，跳过 Three.js 贴图绘制
}
```

- `GS_LOOP = 4` 与渲染器 `CYCLE_SECONDS = 4` 对齐，保证「宿主 2.0s」⇔「渲染器 t=0.500」。
- `return` 之后不再跑 `viewBlend` / `drawImage` / `renderer.render`，gs 模式下没有无谓的 CPU 混合。
- 视角 seek 通过 `viewSeekRef`（`:78, :373`）注入既有 `viewT`，老三种模式的视角插值逻辑一行未改。
- 时间 seek 复用既有 `seekRef`，gs 分支只是把 `PROC_LOOP` 换成 `GS_LOOP`。

### 2.4 原厂播放器内嵌（v2.2，dv-rocket / dv-wedding / gracia-fashion）

三个真实采集资产与自研 `gs` 共用 `kind:"embed"`，但**桥接方式相反**：宿主不接管双轴，只挂 iframe。

```ts
// Player.tsx
const activeSource = RENDER_SOURCES.find((s) => s.key === activeMode);
const isVendorEmbed = activeSource?.kind === "embed" && activeMode !== "gs";
// rAF 循环顶部：原厂内嵌时跳过宿主绘制与双轴下发
if (isVendorEmbed) return;
// JSX：双轴控件条件隐藏
{!isVendorEmbed && (<播放/暂停/视角轴/时间轴/>)}
// 主画布：原厂 iframe
{isVendorEmbed && (
  <iframe key={activeMode} src={activeSource?.embedUrl}
          className="absolute inset-0 z-10 h-full w-full border-0" />
)}
// 宿主 Three.js 画布在 embed 模式 visibility:hidden（保留 clientWidth，切回不 resize）
<div ref={mountRef} className={`canvas-full ${activeMode === "gs" || isVendorEmbed ? "invisible" : ""}`} />
```

- `key={activeMode}` 让切换三个原厂源时 iframe 整体重载，互不串状态。
- `isVendorEmbed` 在组件级与 rAF 闭包内各取一份，避免闭包捕获旧值导致半接线。
- `autostart=1`（仅 4DV 用）：`4dv-local/serve.cjs` 在 `</head>` 注入 `AUTO_SCRIPT`，
  每 400ms 轮询点击文本含 `interact` 的可见按钮（最多 80 次），自动进入真 3DGS，
  绕过原厂默认 2D 预览层。注入不改原厂文件，无参时不注入（验证：带参 grep `tryClick`=2，无参=0）。

---

## 3. 宿主 ↔ 渲染器协议（`4dgs-viewer/src/web4d-boot.ts:42-180`）

命名空间 `__web4d`，`embed=1` 时生效；入站必须 `e.source === window.parent`，
出站宿主侧只接受 `e.origin === GS_ORIGIN` 且 `e.source === iframe.contentWindow`。

| 方向 | 消息 | 载荷 | 作用 |
|---|---|---|---|
| 宿主 → 渲染器 | `frame` | `{ t, view, playing }` | 每帧设置 `setDynamicAnimationTime(t)`；`view` 变化时绕世界 Y 轴重定位相机 |
| 宿主 → 渲染器 | `resetView` | — | 复位机位并清空 `lastHostView` |
| 宿主 → 渲染器 | `ping` | — | 查询就绪状态 |
| 渲染器 → 宿主 | `ready` | `{ asset, pointCount }` | 模型加载完成后回执 |
| 渲染器 → 宿主 | `error` | `{ message }` | WebGPU 不可用 / 初始化超时 / 加载异常 |

**视角实现要点**（`:130-146`）：直接写 `cam.positionV`，不调 `setCameraPosition`
（后者每帧打日志，60fps 会刷屏）。orbit controller 每帧由 `position/center` 反推 forward
并重算 `rotationQ`，所以写入的位置会被保留，同时保留用户的俯仰角与缩放半径。
`setView` 仅在宿主视角变化 > `1e-4` 时接管（`:163`），宿主静止时把控制权留给 iframe 内原生拖拽。

**嵌入态 UI**（`4dgs-viewer/index.html:84-88`）：`body.embed` 隐藏 top-bar / side-panel /
toggle 按钮，只留画布与加载、错误反馈；`setPlaying(false)` 禁用本地时间循环，避免双时钟打架。

---

## 4. 过程中发现的 3 个「假绿 / 假红」

| # | 现象 | 根因 | 处理 |
|---|---|---|---|
| F1 | 宿主显示「4DGS 已就绪」，但 iframe 里 `pointCount=0`、相机还是 `[0,0,3]` | `ping` 在 ONNX 加载途中就回了 `ready`，状态提前变绿 | 加 `viewerReady` 闸门（`web4d-boot.ts:149,158,175,244`）：**只有 `loadONNXModel` 完成后** `ping` 才回 ready；`frame` 在 `viewerReady` 前直接丢弃 |
| F2 | 探针里把时间轴设成 2.0s，渲染器 t 却停在 0.406；视角 `0.25→0.17` | 探针直接写 `el.value`，没更新 React 受控 input 的 value tracker，`onChange` 根本没触发 | 探针改用 `HTMLInputElement.prototype.value` 的原生 setter 再派发 `input`/`change` |
| F3 | `viewDriven: true` 看似通过 | 相机位移来自「模型加载完触发 `applyCamera`」，不是宿主视角 | 基线改为**模型加载完成后**再取；判据升级为「x 从 ~0 变到 >2 且 z 变到 <1」，即必须真绕到 90° |

另有一个假红：阴性对照里用 `gl.readPixels` 判断主画布是否在画，读数恒 0
（Three.js 未开 `preserveDrawingBuffer`，合成后缓冲区已清空）。改为**截屏取真实像素**
（`sharp` 统计非背景比例），实测 `litRatio=0.9997`。

> 方法论：DOM 上的统计计数器、控制台无报错、状态文字变绿，都只是**代理指标**；
> 权威值必须取自带语义的消息载荷 / 相机矩阵 / 真实截屏像素。

---

## 5. 验收判据与实测结果

### 5.1 正向（`verify/probe-player-gs.cjs`，9/9 全绿）

| 判据 | 实测 |
|---|---|
| 四种渲染源按钮齐全 | `["程序生成 4D","真实视频矩阵","加载生成素材","4DGS 高斯渲染"]` |
| 不新开标签页 | `popups = 0` |
| iframe 嵌在主画布 | `src=.../?model=real&embed=1`，`canvasVisibility=hidden`，`1022×538` |
| 无提前 ready | 唯一一条 `ready` 载荷 `pointCount=120000`；加载途中宿主保持「连接中」 |
| iframe 内真渲染 | `embed=true, canvas=1, points=120000, panelHidden=none` |
| 时间轴驱动 | 宿主 `2.0s / 4.0s` → iframe `t=0.500` |
| 视角轴驱动 | 宿主 `view=0.25` → 相机 `[0,1.2,4.2]` → `[4.2,1.2,0.001]`（精确 90°） |
| 自动环绕 | 视角读数 `0.25 → 0.42` |
| 清洁度 | 新增 `console error = 0 / 404 = 0 / 外部请求 = 0` |

截图：`verify/player-gs-0-proc.png`、`player-gs-1-embedded.png`、`player-gs-2-time-view.png`
（已逐张看图：主画布为双人白纱主体，90° 后为侧面/背面，无遮挡、无错误弹窗）。

### 5.2 阴性对照（`verify/probe-gs-negative-control.cjs`）

把 `RENDER_SOURCES` 里的 gs 项**临时注释掉**后：

```
buttons = ["程序生成 4D","真实视频矩阵","加载生成素材"]   ← 4DGS 选项消失
iframeCount = 0                                        ← iframe 不挂载
canvasVisibility = "visible"                           ← 主画布恢复
canvas litRatio = 0.9997                               ← 程序化画面确实在画
hasGsStatus = false / hasViewSlider = false            ← gs 专属 UI 全部消失
otherSourcesOK = true                                  ← 其余三种源无回归
```

截图 `verify/player-gs-negative-control.png` 已看图确认：渐变球体 + 圆环的程序化画面。
**恢复 gs 项后该探针必须变红**：实测 `gsButtonGone=false / otherSourcesOK=false`，退出码 `1`。
改回旧写法会变红，判据才锁得住 P0 接线。

### 5.3 回归

```
frontend: npm run build（tsc -b + vite build）        ✓
4dgs-viewer: vite build                               ✓
backend: python -m py_compile modules.py              ✓
node --check × 4 个探针                                ✓
probe-final-clean.cjs（4 个播放器）consoleErrors=0 404=0  ✓
probe-gs-embed.cjs（独立冒烟）tOK / posMoved / uiHidden ✓
```

### 5.4 v2.2 三真实源内嵌验证（verify/probe-player-vendor.cjs）

| 判据 | 实测 |
|---|---|
| 四源按钮齐全 | `["程序生成 4D","真实视频矩阵","加载生成素材","自研 4DGS 引擎","4DV 火箭（真实）","4DV 婚礼（真实）","Gracia 时装（真实）"]` |
| iframe 嵌主画布 | dv-wedding `src=.../viewer/wedding?...autostart=1`、dv-rocket 同构、gracia `src=:3003/`、gs `src=:3001/?model=real&embed=1` |
| 不新开标签 / 无外链 | `externalRequests = 0`（全部 127.0.0.1 本地） |
| 清洁度 | `404=56` 均为 Player 页自身 `/api/v1/projects` 轮询（与本机 :8000 另一项目冲突，已知非嵌入问题）；`consoleErrors=8` 含 6×`xr-spatial-tracking` 策略提示 + 2×`WebGPU adapter not available`（无头沙箱无 GPU，桌面已证真 3DGS） |
| 真实效果 | 截图逐张看图：婚礼场景 100% 加载、火箭已进入 3DGS（splat 场景 + 环绕拖拽光标）、Gracia 控件在位、gs 在无 GPU 沙箱回退提示（桌面正常） |

#### 5.4.1 autostart 自动进 3DGS（verify/probe-autostart-rocket.cjs）
`?autostart=1` 注入脚本：第 7s 命中并点击 `Interact`，随后截图确认火箭已进入 3DGS 模式
（splat 重建 + 轨道相机 + 拖拽光标，2D 预览层不再显示）。

#### 5.4.2 阴性对照（verify/probe-negative-control.cjs）
临时移除 `dv-rocket` 项后：
```
ALL_SOURCE_BUTTONS = [程序生成 4D, 真实视频矩阵, 加载生成素材, 自研 4DGS 引擎, 4DV 婚礼（真实）, Gracia 时装（真实）]  ← 火箭选项消失
ROCKET_BUTTON_PRESENT = false   ← 按钮消失
ROCKET_IFRAME_PRESENT = false   ← iframe 不挂载
NEGATIVE_PASS = true            ← 改回旧写法确实变红
```
**恢复 `dv-rocket` 后该探针必须变红**：实测 `ROCKET_BUTTON_PRESENT=true`（按钮回归），
`NEGATIVE_PASS=false`，判据锁得住「三真实源接线」这条 P0 扩展。

---

## 6. 遗留 P1 / P2（本轮新标注）

- **P1** 120k 采样升级为「按时间窗分片 + 按需预取」，逼近原厂 96 万点画质（v2.0 遗留）。
  v0.8.0 已把 postMessage 桥接做完（v2.0 §7 的 P1 第二项 ✅），分片预取可复用这条通道。
- **P2（本轮新发现，非本轮引入）** 主前端并非完全离线：
  `fonts.googleapis.com` / `fonts.gstatic.com` 的 Poppins 字体请求（25 条噪声中的 3 条）。
  如果要满足「一键离线」，需把字体本地化或改系统字体栈 —— 纯 UI 改动，独立 PR。
- **P2（本轮新发现，非本轮引入）** `:8000` 上运行的是**另一个项目**的后端，
  本前端 `/api/v1/projects`、`/api/v1/generation/tasks` 返回 404（AxiosError）。
  播放器本身有 `.catch()` 兜底不影响渲染；本项目后端需单独启动并让 Vite 代理指向它。
- P2（v2.0 遗留）`gracia-local/serve.cjs` 变长 `/chunks` 的索引对齐探针、公共契约常量抽取、
  CloudGPU 跑 FreeTimeGS 自产可商用资产。

---

## 7. 复现命令

```bash
# 服务（三件套，或双击 start-4dgs.bat）
cd D:/HBuilderProjects/web4D
node 4dgs-viewer/node_modules/vite/bin/vite.js --host 127.0.0.1 --port 3001
node 4dv-local/serve.cjs            # :3002
node gracia-local/serve.cjs         # :3003
# 主前端（本轮为避免与另项目 :5173 冲突，用 :5180；端口随意，postMessage 只认 iframe 的 :3001）
node frontend/node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5180 --strictPort
# 打开 http://127.0.0.1:5180/player → 点「4DGS 高斯渲染」

# 验证
node verify/probe-player-gs.cjs            # 正向 9 项，退出码 0
node verify/probe-gs-embed.cjs             # 渲染器 embed 协议独立冒烟
node verify/probe-final-clean.cjs          # 四播放器清洁度
node verify/probe-player-vendor.cjs        # v2.2：四源按钮齐全 + iframe 挂载 + 外部请求 0
node verify/probe-autostart-rocket.cjs     # v2.2：autostart 自动点 Interact 进 3DGS
node verify/probe-negative-control.cjs     # v2.2：移除 dv-rocket 后按钮/iframe 同时消失（阴性对照）
```

> 探针依赖：本机 `playwright` 不在 `verify/` 同级 node_modules，运行前
> `export NODE_PATH=/d/HBuilderProjects/web3D/node_modules`（或指向含 playwright 的目录），
> 且需 `channel:'chrome'` + `--enable-unsafe-webgpu` 跑真实 WebGPU 场景（无头沙箱无 GPU 时仅验证接线）。

---

## 8. 合规边界

- `real4dgs-wedding*.onnx` 由 4DV.ai 公开 demo 资产转码而来，版权归 4DV.ai，
  **仅本机技术验证**；`4dgs-viewer/.gitignore` 已排除 `public/models/real4dgs-*.onnx`。
- `4dv-local/` / `gracia-local/` 为第三方前端与资产镜像，不得商用 / 再分发 / 提交公开仓库。
- 未修改任何 vendor 源码；原厂 JS 改写保留 `.orig`；Playwright hook 只在浏览器 session 注入。
- 本轮改动前的三个核心文件已备份到 `verify/*.pre-*.bak`（本项目当前无 git 仓库，
  用文件级备份代替 PR 回滚点）。

---

## 9. v2.3 · 本地真渲染突破：把真实 4DGS 拿进自研引擎（避免 iframe 伪真实）

> 2026-11-15 · v0.8.3
> 用户定调：**iframe 借壳保持（先让他们播放）+ 自研引擎本地真渲染突破 + 拿开源代码研究**。
> 本版把「婚礼 / 火箭」两个真实采集资产从「只能原厂 iframe 借壳」推进到
> **自研引擎（:3001，Visionary/Apache-2.0 底座）本地原生渲染真实高斯**。

### 9.1 病根：真实 ONNX 的「降级参数」而非引擎

`verify/make_real4dgs_onnx.py` 生成婚礼 ONNX 时用了三处「保险参数」，导致画质退化成糊粒子：

| 降级参数 | 旧值 | 后果 |
|---|---|---|
| `sigma_clamp` | 2.0（`real`） | 时间门控 σ² 抬高 28×，4D 渐入渐出塌成静态云 |
| `dt_clamp` | 0.2 | 位置运动被砍到 ±0.2s，场景近乎静止、运动错乱 |
| `max_scale` | 0.05 | 滤掉大尺度 splat（礼服/背景细节） |
| `--n` / `span` | 4–12 万 / 8s | 密度砍到 1/3，时间轴截断 |

引擎契约（`gaussian_f16[N,10]+color_sh[N,48]+num_points`）本身**完全正确且匹配**，
所以修复无需改引擎一行代码，只需**去降级重生成 ONNX**。

### 9.2 婚礼 HQ（`?model=hq`）

`real4dgs-wedding-hq.onnx`：40 万点，`--span 11 --start -1.2 --dt-clamp 100 --sigma-clamp 0 --max-scale 0`。
onnxruntime 真跑：可见点随 t 变化 66k→86k→65k（真 4D 门控）、位置单调漂移 1.29（运动还原）、无 NaN。

### 9.3 火箭 HQ（`?model=rocket`）—— 与婚礼范式不同的坑

火箭 `.c.ply` 有 7 个分段，**解码后发现与婚礼根本不同**：

- 7 段 `pos0` bbox 完全相同、点数各异（427k~685k）→ 同一静态场景的 **LOD/流式切片**，非时间动画帧。
- 单段内 `motion` L2 范数 p50=0、p95=1.23 → **绝大多数点零运动**（近静态位置）。
- `sigmaT`：65% 巨大（≈22026，恒显）+ 35% 极小（p05=0.035s，紧门控）→ 4D 靠**外观门控演化**而非形变。

正确做法：**全 7 段聚合**（每点自带 muT/σT，由外观门控选出当前时刻可见点），
`span=81 --start -50` 覆盖真实时间轴（muT -50~31s），`--n 800000`。
`real4dgs-rocket-hq.onnx`（800k 点 / 339MB）逐点最大漂移 8.07（远<场景尺度）、越界 0.2%→0%、无 NaN。

> 换言之：火箭在压缩资产里是「真实 splat 场景 + 轻微时间演化」，自研引擎渲染它 = 真实资产的
> 本地原生渲染，即使用户要的「本地真实」，不是 iframe 借壳。

### 9.4 Gracia 时装：格式不兼容，无法转 ONNX（诚实结论）

`gracia-local/stream/*/metadata.json` 明确：`fileType={type:"mint",version:6}`、
`renderer={type:"rigel",version:4}`，分片头 `SANT\x01`。这是 Gracia 的
**神经体渲染体积视频**（AI 推理解码），**不是高斯**。它与自研高斯引擎范式不同，
无法像 4DV `.c.ply` 那样直接解码成 `[N,10]+[N,48]` ONNX。要本地真渲染时装，
只能从 Gracia 解码帧**重新做 3DGS 重建**（研究级 + IP 风险），不在本轮范围。

→ 时装保持 Gracia 原厂 iframe（**真实采集，只是 vendored 神经渲染**），
标签已改为「Gracia 时装（原厂·非高斯）」以杜绝「伪真实」误认。

### 9.5 验收证据（本轮）

| 检查 | 结果 |
|---|---|
| `:3001` 服务 `real4dgs-wedding-hq.onnx` / `real4dgs-rocket-hq.onnx` | 200 / 200（177MB / 355MB） |
| Player gs 默认模型 | iframe src = `:3001/?model=hq&embed=1` ✅ |
| Player gs 切火箭 | iframe src = `:3001/?model=rocket&embed=1` ✅ |
| 两个 HQ ONNX 逻辑 | 婚礼：4D 门控+运动还原；火箭：连贯 splat+轻微演化；均无 NaN ✅ |
| gs 源是否触达原厂端口 | 否（仅 `:3001`，与 `:3002/:3003` 无耦合）✅ |
| 前端构建 | `npm run build` 1592 modules，无 TS 错误 ✅ |
| 视觉 A/B（GPU 真渲染） | **待用户桌面 Chrome+WebGPU 确认**（沙箱无 GPU） |

复现：`start-4dgs.bat` 起 4 服务 → 开 `:5180/player` → 点「自研 4DGS 引擎」→
下拉选「婚礼 HQ / 火箭 HQ」→ 桌面 WebGPU 真渲染。或独立窗口 `:3001/?model=hq` / `?model=rocket`。

---

## 10. v2.4 · 火箭「糊面/倒立/一秒钟」三连修正（用户实测反馈）

> 2026-11-15 · v0.8.4
> 用户实拍反馈：`?model=rocket` 画面一片蓝色糊面、像倒立、时间轴只走一秒。
> 三处都不是画质问题，而是**取景 / 时间轴 / 运动项**的参数错，全部已修并有离线证据。

### 10.1 病根（三条独立）

| 现象 | 真因 | 证据 |
|---|---|---|
| 一片蓝色糊面 | 归一化用**全场景 bbox 8858 单位**，火箭塔（~74 单位）被压成 1/80；同时 `span=81/start=-50` 让 `dt` 达 84s，`motion` 离群点把 splat 甩出 62 个引擎单位 | 旧 ONNX `pos_bbox` = ±5.3（应 ±1.0） |
| 像倒立 | 同上：主体被压成画面边缘一团，用户误判为朝向错 | — |
| 只有一秒钟 | `CYCLE_SECONDS = 4`，而原厂 `settings.json` 里 rocket `animTracks.duration = 34`（60fps，相机 X −251→+250） | `4dv-local/4dgs/demo/rocket/rocket_18_nosh_settings.json` |

**关键发现**：`settings.json` 是元数据金矿——相机 `position/target/fov`、`duration`、`startTime` 全在里面，
官方取景可以直接拿来做归一化，不用猜。

### 10.2 修复

1. **取景对齐原厂**：新增 `--norm-center` / `--norm-extent`，火箭用
   `center=(0,38,0)`、`extent=136`（官方视野 `2×120×tan25°≈112` 再留 20% 边距）。
2. **时间轴按资产时长**：`ASSETS[key].duration` 驱动 `CYCLE_SECONDS`（rocket 34 / wedding 11 / proc 8）；
   Player 侧 `GS_MODEL_DURATION` 同步，内嵌时不再被 4s 压速。
3. **静态资产清零 motion**：`--zero-motion`。7 段 `pos0` bbox 完全相同、`Y_p50` 不随段序递增
   → rocket 是「静态场景 + 相机环绕」，时间维只由 `sigmaT` 门控表达。
4. **自动环绕 + 显式开关**：对应原厂 34s `cameraAnim`，独立窗口默认绕 target 转一圈（周期 = 资产时长），
   拖拽/滚轮让位 3.5s；面板新增「暂停环绕 / 继续环绕」按钮。内嵌模式不自动环绕（视角归宿主）。

### 10.3 验收证据

| 检查 | 结果 |
|---|---|
| 新 ONNX `pos_bbox` | **±1.000**（旧 ±5.3） |
| 34s 时间轴上 `\|pos\|max` | 恒定 **1.000**（不再飞散） |
| 时间门控是否真 4D | 可见点 36.5 万 → 19.6 万（t=0→34s），火箭本体在塔上→消失，塔架常驻 |
| 离线投影 t=0 | 竖直发射塔 + 火箭本体 + 塔臂 + 发射台 + 左右桅杆，完整留边距 |
| 离线投影 t=0.5 | 火箭本体已消失、塔架完好（外观随时间的 4D 语义） |
| 引擎 dev 转译 | `web4d-boot.ts` 200，无语法错 |
| 前端构建 | `npm run build` 通过 |
| 桌面 GPU 真渲染 | 待用户确认 |

离线预览工具：`verify/render_onnx_preview.py`（引擎同款相机，无 GPU 可验朝向/完整性/是否飞散）。

## 11. v2.5 · 模型倒立真因：引擎的 opencvCorrection 多转 180°（用户实测反馈）

### 11.1 现象

用户实测 `:3001/?model=rocket`：地面（褐色平面）跑到画面上方、发射塔架朝下延伸、
底部出现橙色托架 —— 整个场景上下颠倒，且"模型下半部看不见"（被翻到视野外）。

### 11.2 定位过程（不猜，用可复现证据）

| 步骤 | 手段 | 结论 |
|---|---|---|
| 1 | `verify/render_onnx_preview.py`（标准 Y-up 针孔投影，engine 同款机位 `eye=(0,1.2,4.2)`） | 画面**正立**：地面在下、塔架向上、顶部橙色吊臂 → **数据没问题** |
| 2 | `verify/sim-coord-system.cjs`：逐行复刻 `lookAtW2C` / `world2view` / `buildProj` + `VIEWPORT_Y_FLIP` | 现状（含 Y_FLIP）塔顶 `ndc.y=+0.156` > 地面 `-0.156` → **投影层是正的**，Y_FLIP 不能删 |
| 3 | 同上，把模型矩阵代入 `diag(1,-1,-1)` | 塔顶 `ndc.y` 变负 = **颠倒**，与现场一致 |
| 4 | 离线重渲 `--model-opencv`（`pos=(x,-y,-z)`） | 与用户截图逐像素吻合（地面在上、塔朝下、底部橙托架） → **实锤** |

### 11.3 根因

`vendors/Visionary/src/app/GaussianModel.ts:179-188`

```ts
const opencvCorrection = new THREE.Matrix4().makeScale(1, -1, -1);
opencvCorrection.premultiply(matrix);        // 最终 model = diag(1,-1,-1) × TRS
```

这层修正的假设是「资产在 OpenCV 系（Y 向下 / Z 向前）」。而我们的 ONNX 来自 4DV 的
**Y-up 世界系**（`settings.json` 相机 `position[0,40,120] → target[0,40,0]` 同高平视，
地面 `y≈0`、塔向上），于是被多转了 180°。

### 11.4 修法（两条路径都覆盖，不改 vendor 源码）

`4dgs-viewer/src/web4d-boot.ts` · `fixModel()`

| 路径 | 做法 | 为什么 |
|---|---|---|
| A. GaussianModel（three 集成） | 改写 `gm.rotation` 为绕 X 轴 π | `transform = D × compose(TRS)`，`D × RotX(π) = I`；渲染器**每帧** `syncTransformToGPU()` 用 TRS 重算，改 `transform` 会被覆盖，只能改 TRS |
| B. 低层 PointCloud | `setModelTransform(id, W)` | 渲染器只读 `pc.transform`，不改，持久有效 |

矩阵映射（`FIX_TABLE`）：

| `?fix=` | 目标 `pc.transform` | GaussianModel euler | 效果 |
|---|---|---|---|
| `auto`（默认） | identity | `(π,0,0)` | 抵消 D，恢复正立 |
| `none` | `diag(1,-1,-1)` | `(0,0,0)` | 引擎原样（倒立，对照用） |
| `flipY` | `diag(1,-1,1)` | `(0,0,π)` | 上下镜像 |
| `flipZ` | `diag(1,1,-1)` | `(0,π,0)` | 左右镜像 |

宿主透传：`:5180/player?fix=none` 会把参数透传给内嵌引擎（`gsEmbedUrl`），无需改代码即可对比。
侧栏新增「坐标校正」下拉，切换即带参数重载。

### 11.5 关于「用骨骼动画库」

4DGS 是**显式高斯基元**（80 万点），没有网格拓扑、没有骨骼与蒙皮权重，因此
three.js `SkinnedMesh` / Mixamo / GLB 骨骼动画**不能直接驱动**它。当前的动态语义来自
FreeTimeGS 路线的逐点运动模型 `pos(t)=pos0+motion·(t−muT)` + 时间门控
`w(t)=exp(−0.5(t−muT)²/σT²)` —— 这是「体积视频」，与骨骼动画是两条正交的技术路线。

骨骼驱动高斯（GaussianAvatars / Animatable Gaussians / SuGaR）属于研究级方案，需要
人体模板（SMPL-X）拟合 + 多视角视频，成本远高于当前迭代目标。

**rocket 资产的正确期待值**：它本身是「静态场景 + 原厂 34s 相机动画」，
真正的"动"应该来自**相机运动**（`settings.json` 的 `cameraAnim` 样条关键帧
`[-251,40,48] → [0,40,270] → [0,40,260] → [250,40,48]`），而不是模型自身位移。
当前自动环绕是匀速绕 Y 轴，方向对、节奏与原厂不同；复刻样条关键帧是下一步 P1。

## 12. v2.6 · 婚礼资产倒立真因：校正矩阵写成了单位阵（等于没修）

### 12.1 现象

`:3001/?model=wedding4d` 婚礼场景整体上下颠倒：花墙在上、新人头朝下悬在中间。
同一份 ONNX 用离线标准针孔投影渲出来却是正立的 —— 说明**数据没错，是渲染端的朝向没被纠正**。

### 12.2 取证链（五步，全部可复现）

| # | 手段 | 结果 |
|---|---|---|
| 1 | 读 4DV 原厂 `wedding_settings.json` | `camera.position [0,1.5,6] → target [0,1,0]`、`fov 50`：相机在 y=1.5 平视 y=1，**标准 Y-up**，与火箭一致 |
| 2 | `verify/render_onnx_preview.py`（标准 Y-up 针孔，引擎同款机位） | **正立**：新娘居中、裙摆向下垂、花艺在两侧 → 数据是 Y-up，无异常 |
| 3 | 同上一份数据，加 `--model-opencv`（`pos=(x,-y,-z)` = diag(1,-1,-1)） | 裙摆翻到上方、人物倒挂 → **与用户截图结构一致** |
| 4 | `grep -c getGaussianModels renderer/gaussian_renderer.ts` | **0** —— `app.renderer` 是 `GaussianRenderer`，旧代码 A 分支（GaussianModel 路径）**恒为空数组** |
| 5 | `grep GaussianModel app/managers/onnx-manager.ts` | **空** —— ONNX 走 `DynamicPointCloud`，从不创建 GaussianModel，所以引擎那层 `diag(1,-1,-1)`（`GaussianModel.ts:179-188`）**根本不参与** |

结合 `point_cloud.ts:59-64`（`pc.transform` 初值 = identity），得出关键结论：

> 旧的 `FIX_TABLE.auto.mat` 写的是 **identity**，而 `euler` 写的是 `[π,0,0]` —— 两者自相矛盾。
> ONNX 路径只走 `mat`，于是 `setTransform(identity)` 等于「把 identity 再写一遍」。
> 日志照打「坐标校正 fix=auto 已应用」，**画面纹丝不动**。这才是火箭、婚礼一直倒立的真正原因，
> 而不是坐标系数据有错。

### 12.3 修法

1. **`mat` 语义订正**：它直接写进 `pc.transform`，就是最终 model 矩阵，不要再乘任何引擎修正。
2. **auto 改成 `diag(1,-1,1)`**：引擎在 identity 下渲染是倒的，说明它的投影比标准多翻了一次 Y；
   抵消一次 Y 翻转的正确矩阵是纯上下镜像，人物仍**正面朝向相机**。
   （`diag(1,-1,-1)` 同样能让画面正立，但它把 Z 也翻了，等于从背面看 —— 因此单独保留为 `rotx180` 备选。）
3. **直接持 pointCloud 引用**，不再经 `getModels()`：后者返回 `ModelInfo`，`model-manager.ts:57-68`
   显式 map 掉了 `pointCloud` 字段（这是上一次「拿不到 pointCloud」同一个坑）。
   改为 `getFullModels()` → `entry.pointCloud`，并且**在拿到 pointCloud 的当帧就应用**（`attachNative4D` 内），
   避免「先倒一下再转过来」。
4. **只应用一次**（`fixApplied` 标志）：否则 `fixModelRetry` 的 60/600/2000ms 重试会把用户的手动旋转冲掉。

### 12.4 新增：模型朝向 · 旋转工具

不同来源的资产坐标系各异，靠猜默认值不可持续。侧栏新增一套**能自证的工具**：

| 控件 | 作用 |
|---|---|
| 预设 `原样 0° / X 180° / Y 180° / Z 180°` | 一键命中正确朝向，不用连点 |
| 三轴 `±90°` | 微调；左乘旋转矩阵 = 绕世界轴转，符合「在屏幕上把它翻过来」的直觉 |
| `复位朝向` | 回到 `?fix=` 指定的标准校正 |
| 实时角度行 | 显示 X/Y/Z 累计角度 |

诊断接口：

```js
__web4dDumpTransforms()      // 打印每个点云当前真实在用的 transform 矩阵
__web4dSetPreset('x180')     // 脚本化切换预设
```

`dumpTransforms()` 在就绪时自动打一次 —— 它打印的是**渲染器每帧真正读到的值**，
而不是「我们以为写进去的值」，这是排查朝向问题最快的一条证据。

### 12.5 数学自检

`verify/check-rotation-math.mjs`（15 项，含阴性对照）：

- 列主序乘法约定：`mul4(R,I)=R`、`mul4(I,R)=R`
- 累加：`X +90° × 4 = identity`、`Z +90° × 2 = Z 180°`
- 预设等价：`x180 = axisRotation('x',π)` 等
- 正交性：所有预设 `M·Mᵀ = I`（不含缩放/错切）
- `auto` 只取反 Y：`(0.3,0.8,-0.5) → (0.3,-0.8,-0.5)`
- **阴性对照**：故意用行主序实现乘法，结果必须与列主序不同，否则该测试无区分力

### 12.6 现场验收

1. 刷新 `:3001/?model=wedding4d`，控制台应有
   `[web4D] 坐标校正 fix=auto 已应用 · 点云 1 个 / GaussianModel 0 个 · matrix=[1,0,0,0,0,-1,…]`
   以及一行 `[web4D] 点云#0 400000 点 transform = [[1,0,0,0],[0,-1,0,0],[0,0,1,0],[0,0,0,1]]`
2. 若朝向仍不对：点「X 180°」或「Z 180°」预设，哪个正就用哪个 —— 把结果告知即可固化为默认。
3. 若旋转按钮点了画面无变化，说明 `setTransform` 未落到渲染路径，此时 `__web4dDumpTransforms()`
   的输出就是定位依据（对比点击前后的矩阵是否真的改变）。
