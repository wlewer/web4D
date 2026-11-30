# 真实 4D 高斯资产本地化 · 4DV.ai 与 Gracia 技术拆解 v1.0

> 2026-11-15 · web4D · 全部结论来自**运行时网络取证 + 本地实跑截图**，非文档推测。
> 前作见 `docs/4DGS渲染引擎与4DV.ai原理-v1.0.md`（Visionary / ONNX 生成器范式）。

---

## 0. 结论摘要

| 站点 | 引擎 | 4D 资产格式 | 本地状态 | 端口 | 体积 |
|---|---|---|---|---|---|
| **4DV.ai** `/viewer/rocket` | PlayCanvas + WebGPU + 4 个 WASM | `.c.ply` 压缩 PLY 分段（含 `motion`/`time`） | ✅ **完全本地**：rocket + wedding 两个 demo | 3002 | 191 MiB |
| **Gracia** `/playcanvas.html` | PlayCanvas 2.17 + `@gracia/web-sdk`（WebGL/WebGPU hybrid） | `.mint` 流（header + 16 chunks，rigel v4） | ✅ **完全本地**：Fashion 红裙人物，外部请求 = 0 | 3003 | 186 MiB |
| **Visionary** 中文教程 | WebGPU + ONNX Runtime Web | ONNX Gaussian Generator | ✅ 上一版已跑通（程序化合成资产） | 3001 | 10 MB |

**核心判断**：4DV 和 Gracia 都**不在浏览器里跑神经网络**，4D 是「离线烘焙好的显式高斯基元 + 运动/生存时间属性」，浏览器只做 **解码 → 时间索引 → 深度排序 → Splatting**。这与 Visionary 的「每帧 ONNX 推理生成高斯」是两条完全不同的工程路线；前者是产品化 4D 视频，后者是算法研究平台。

对 web4D 项目最有价值的借鉴不是抄播放器，而是 **`.c.ply` 的 `packed_motion` / `packed_time` 数据契约**——它让「时间轴」成为资产属性而非渲染源切换，正好能补上本项目 `(view, time)` 渲染源抽象里最弱的一环。

---

## 1. 4DV.ai 的真实实现（运行时取证）

### 1.1 资源链路

首页只是个 iframe：`https://www.4dv.ai/viewer/rocket?nowheel&lang=en&showdemo=4dv`。

| 环节 | 实测地址 / 内容 |
|---|---|
| 内容清单 | `GET /api/v1/viewer?showdemo=4dv` → 19,320 B JSON，**12 个 demo**（new_jazz / rocket / wedding / cat / timtalk / corgi / dance_color / dance / jazz / ysjf-sjg / shiku_dtwd / timtalk_t1） |
| 每项字段 | `plyPath`（逗号分隔分段）、`settingPath`、`posterPath`、`audioPath`、`previewPath`、`lowPlyPath` / `lowVRPlyPath` / `highPlyPath`、`timeOption`、`xrType` |
| 4DGS 分片 | `a1.4dv-intelligence.com/4dgs/demo/rocket/40w+sh0/02~08.c.ply`（7 段，10–16 MB/段） |
| 配置 | `rocket_18_nosh_settings.json`（相机 fov/位置、34s animTracks、背景色） |
| 预览 | `rocket.webm` 9.7 MB、`rocket_35s_audio.wav` 6.7 MB |
| 解码器 | `compressed_ply_bg.wasm`(70 KB)、`temporalTree_bg.wasm`(28 KB)、`gsplatSorter_bg.wasm`(41 KB)、`sog4d_bg.wasm`(307 KB)、`float_ply_bg.wasm`(75 KB) |

### 1.2 `.c.ply` 文件头（关键证据，本地文件实测）

```
ply
format binary_little_endian 1.0
element chunk 1672
property float min_x / min_y / min_z / max_x / max_y / max_z
property float min_scale_* / max_scale_*        # 包围盒：位置/尺度
property float min_r / min_g / min_b / max_*    # 颜色
property float min_motion_x/y/z / max_motion_*  # ← 运动向量包围盒
property float min_time_scale / max_time_scale  # ← 时间尺度
property float min_time / max_time              # ← 生存时间
element vertex 427969
property uint packed_position
property uint packed_rotation
property uint packed_scale
property uint packed_color
property uint packed_motion                    # ← 4D 维度 1
property uint packed_time                      # ← 4D 维度 2
end_header
```

**这才是 4DV 的「4D」**：每个高斯基元是 6 个 uint32（24 B），其中 `motion` 描述它在时间窗内的位移、`time` 描述它出现/消失的时刻；`chunk` 元素存 1672 个子块的 min/max 包围盒，用于快速剔除与时间窗裁剪。7 段 × ~43 万基元 ≈ 300 万 splat，34 秒内容。

### 1.3 时间轴机制

`timeOption = "0,5,5,5,10,5,15,5,20,5,25,5,30,4"` → 每 5 秒一个窗口，末段 4 秒，共 7 段对应 7 个 `.c.ply`。

浏览器日志（本地实跑，非推测）：

```
[loadTimelineIndexes]: 186 ms
[temporalTree.initBuffer] window=25.000: 20 ms
[updateTexture.position] window=25.000: 122 ms
[updateTexture.covar]    window=25.000: 125 ms
[updateTexture.color]    window=25.000:  68 ms
[updateTexture.motion]   window=25.000:  71 ms
[updateTexture.time]     window=25.000:  88 ms
[temporalTree.build]     window=25.000: 337 ms
♻️[updateDataCycle]: 593 ms
```

即：**按时间窗加载对应分片 → WASM 解 packed 字段成 GPU 纹理 → `temporalTree` 建时间索引 → `gsplatSorter` 按深度排序 → PlayCanvas WebGPU 光栅化**。`motion`/`time` 在 shader 里插值，无需 MLP。

与 FreeTimeGS 论文的关系：思路同源（基元带时间属性、跨时间共享而非逐帧独立），但工程形态是**离线烘焙 + 分段流式**，不是论文里的可训练连续场；`sog4d_bg.wasm` 与 `*.4dv` 文件（dance_color 等）说明 4DV 还在向 SOG4D 压缩格式迁移。

---

## 2. Gracia 的真实实现

| 环节 | 实测内容 |
|---|---|
| 前端 | PlayCanvas 2.17（jsDelivr ESM）+ `@gracia/web-sdk/aio`(2.75 MB) + `/wasm`(995 KB，Emscripten 胶水，**wasm 内嵌 base64**，`AGFzbQ` 头) |
| 渲染挂载 | `GraciaPlayer.create(..., { gl: app.graphicsDevice.gl, backend: 'hybrid' })` → WebGL 上下文 + WebGPU 混合；`GraciaSplats.attach(player, app, camera)`；`app.scene.on('postrender:layer', ...)` 里 `renderFrame()` |
| 混合渲染 | 高斯基元与 Mesh 展台/阴影共存，`setEnvLighting(Float32Array(sh12))` 用 12 个球谐系数做重光照，`shadow-catcher` 投地面阴影 |
| demo 清单 | `GET /api/market/api/v1/demo` → 5 项：Singer / Juggler / Doctor / Cycling / **Fashion** |
| 鉴权 | 页面公开 `DEMO_TOKEN`（JWT，exp 2030），请求头 `X-VIEW-TOKEN` |
| 元数据 | `GET market.gracia.ai/api/v1/streaming/content/{id}` → `metadata.name=...full_streaming_stride_clean.mint`、`fileType={type:"mint",version:6}`、`renderer={type:"rigel",version:4}`、`initialSpawn`（四元数+平移+缩放）、`withAudio:true`、`slowMoAllowed` |
| mint 头 | `GET .../{id}/header` → `{"header":"<base64>"}`，解码 25,928 B |
| 分片清单 | `GET .../{id}/chunks?indexes=0,1,...`（**批量上限 8**）→ 签名 URL 数组 |
| 分片数据 | `streaming-storage.gracia.ai/{id}/{i}?token=...&expires=...` → 约 11 MB 二进制 |
| Fashion 完整规模 | **16 片 × ~11 MB = 180 MB / 25 秒**，另有 8.7 MB wav |
| SDK 其它能力 | `ID=[".mint",".sog"]`、`local://` 源、`openStatic()` 一次性读完整文件 → `sceneOpenStatic()`。**设计上原生支持本地文件播放**（页面「Open file…」） |

**结论**：Gracia 是「服务端切片 + 客户端按需预取」的体积视频流，格式私有但协议简单（header JSON + chunk URL 数组）。它没有公开高斯属性布局，但把协议镜像到本地就能完全离线。

---

## 3. 本地镜像方案（零改业务逻辑）

| 目录 | 作用 | 启动 |
|---|---|---|
| `runtime/4dv/` | 官方 viewer 前端（24 JS chunk + CSS + 5 WASM + 字体/海报）+ `/api/v1/viewer` 清单 + rocket/wedding 资产 | `node serve.cjs` → **:3002** |
| `runtime/gracia/` | 官方 HTML + 两个 SDK JS + 本地 PlayCanvas + 复刻的 `/header` `/chunks` 流服务 + Fashion 16 分片 | `node serve.cjs` → **:3003** |
| `engine/` | 上一版 Visionary WebGPU + ONNX 渲染器 | `npm run dev` → **:3001** |

### 3.1 关键技术处理

| 问题 | 处理 |
|---|---|
| 官方 JS 硬编码 `a1.4dv-intelligence.com` / `af.4dv-intelligence.com` | `tools/relocalize.py` 幂等字符串改写为 `http://127.0.0.1:3002`，保留 `.orig` 备份；wasm 点命名变体映射到已下载的横线命名文件 |
| `/viewer/sw.js` 被 SPA fallback 返回 HTML → `unsupported MIME type` | `serve.cjs` 的 fallback 只对**无扩展名** `/viewer/*` 生效 |
| WASM 线程 / SharedArrayBuffer | 服务返回 `COOP: same-origin` + `COEP: require-corp` + `CORP: cross-origin` |
| `.wasm` / `.ply` / `.webm` MIME + Range | 服务显式 MIME 表 + 206 分段响应 |
| Gracia 流协议 | `serve.cjs` 复刻 4 个端点；`/chunks` 只返回**本地真实存在**的分片，消除末尾预读越界 404 |
| demo 清单 5 项但只镜像 1 项 | `demos.json` 精简为 Fashion，完整清单备份在 `demos.all.json` |
| 外部 HDRI | 本地页默认天空改为 `None`，不请求 polyhaven |

### 3.2 访问地址

```
http://127.0.0.1:3002/viewer/rocket?nowheel&lang=en&showdemo=4dv    # 火箭发射，34s
http://127.0.0.1:3002/viewer/wedding?nowheel&lang=en&showdemo=4dv   # 婚礼人物，8s
http://127.0.0.1:3003/                                               # Gracia 红裙人物，25s
```

> 4DV 页面需点右下角 **Interact** 才进入 3D 交互模式；在此之前显示的是 `previewPath` 的 2D webm 预览。

---

## 4. 实测结果（截图 + 日志 + 网络）

| Demo | 时间轴 | 分段 | 视角轴验证 | 截图 |
|---|---|---|---|---|
| 4DV rocket | `07.9s / 34.4s` → `window=25.000` | 7 段 `.c.ply`，全部本地 200 | 拖拽后塔架从斜侧变正面俯视、地面布局重排 | `verify/4dv-interact-1.png`、`4dv-interact-orbit.png` |
| 4DV wedding | `02.0s / 08.0s` | 2 段（54 MB） | 拖拽后从平视变俯视，新人姿态同步变化 | `verify/4dv-wedding-1.png`、`4dv-wedding-orbit.png` |
| Gracia Fashion | `0:14 / 0:25` → `0:20 / 0:25` | 16 片全部本地 200 | 拖拽后从正面变侧面，红裙模特转身边走 | `verify/gracia-offline-1.png`、`gracia-offline-orbit.png` |

**离线断言**：
- Gracia 复验 `EXTERNAL (0)` —— 零外部请求，header/chunks/音频/SDK/PlayCanvas 全在 127.0.0.1。
- 4DV 业务资源（`.c.ply` / settings / wasm / 海报 / webm / wav）100% 本地；仅剩 PostHog / Sentry 遥测外链，不影响渲染。
- 运行时 `videos: []`（交互模式下无 `<video>` 元素）→ 画面不是视频，是高斯光栅化。

---

## 5. 三种 4DGS 渲染范式横向对比

| 维度 | Visionary（已接入） | 4DV.ai（本次镜像） | Gracia（本次镜像） |
|---|---|---|---|
| 4D 表示 | `time` → ONNX 生成整批高斯 | 每 splat 带 `motion` + `time`，分段烘焙 | `.mint` 私有容器（rigel v4 / mint v6） |
| 时间轴实现 | 每帧跑一次神经网络推理 | 按 5s 窗口换分片 + temporalTree 索引 | 按 chunk 预取（16 片 / 25s） |
| 解码 | ORT WebGPU，输出直写 GPUBuffer | `compressed_ply` WASM 解 uint32 → 纹理 | SDK WASM（内嵌 base64） |
| 是否需训练/推理 | 资产自带网络，浏览器推理 | **浏览器零推理** | **浏览器零推理** |
| 资产体积 | 10 MB（程序化合成） | 84 MB / 34s（rocket）、54 MB / 8s（wedding） | 180 MB / 25s |
| 原生离线 | ✅ | ✅（镜像后） | ✅（镜像后） |
| 可编辑 / 可读格式 | ONNX 开放 | `.c.ply` 是标准 PLY 变体，**可解析** | 私有二进制，只能黑盒播放 |
| 与本项目 `(view,time)` 抽象契合 | 高（时间=推理输入） | **最高**（时间=资产属性，天然可随机 seek） | 中（需 SDK） |
| 许可 | Apache-2.0 | 演示资产，闭源 | 演示资产，闭源 |

---

## 6. 对 web4D 的借鉴路径（分阶段）

| 优先级 | 动作 | 触碰核心路径 | 独立 PR 回归 |
|---|---|---|---|
| **P0** | 把 4DV `.c.ply` 注册为 Player **第三种 `(view,time)` 渲染源**（只读播放，先保留原厂播放器作独立入口） | 否（新增入口） | 否 |
| **P1** | 解析 `packed_position/rotation/scale/color/motion/time` 六个 uint32 → 标准 3DGS PLY，接入 `engine` 自有渲染管线，脱离 4DV 前端 | 是（渲染源解码层） | **是** |
| **P1** | 参照 `chunk` 包围盒 + `timeOption` 实现项目自己的**分段 + 时间树**，把 `.4dv` manifest 契约从「帧矩阵」升级为「分段高斯」 | 是（manifest / Player） | **是** |
| **P2** | 用 `sog4d` / SOG 压缩思路降低资产体积（当前 180MB/25s 太大） | 是（资产管线） | **是** |
| **P2** | 训练端 FreeTimeGS / 4DAnyone 产出**自有可商用** 4DGS 资产 | 否（离线管线） | 是 |

**明确边界**：本次做的是「把原厂播放器 + 演示资产镜像到本地」，**不是**把引擎搬进项目。真正的自有渲染源要到 P1 解析 `.c.ply` 才算落地。程序化 ONNX 资产（上一版）与真实重建资产（本次）不等价，不能混为一谈。

---

## 7. 合规与使用边界

- `.c.ply` / `.mint` 演示资产及官方前端 JS 版权归 **4DV.ai / Gracia** 所有；此处仅作**本机技术验证与格式学习**，不得商用、再分发、上传公开仓库或用于训练数据。
- 所有服务绑定 `127.0.0.1`，不对外暴露；`DEMO_TOKEN` 是官方页面公开发给每位访客的演示令牌，未绕过任何鉴权、未访问非公开内容。
- 未逆向算法核心，只做资源地址改写与协议复刻；`.orig` 备份保留原始文件便于比对。
- 若需可商用资产，必须走 P2 自训练或取得授权。

---

## 8. 验收判据（含阴性对照）

| # | 判据 | 改回旧写法必须变红 |
|---|---|---|
| 1 | 4DV 交互模式拖拽后画面投影改变，且 `videos: []` | 只停在预览层不点 Interact → 拖拽视角不变（**阴性对照**：证明 2D webm 不是 4D） |
| 2 | 控制台出现 `updateTexture.motion` / `updateTexture.time` / `temporalTree.build window=N` | 删除任一 `.c.ply` → 该 window 日志消失并 404 |
| 3 | Gracia 网络日志 `EXTERNAL = 0` | 把 `MARKET` 改回 `https://market.gracia.ai` → 外部请求 > 0 |
| 4 | Gracia 16 个 chunk 全部 200，时间推进到 `0:20 / 0:25` | 删掉 `chunks/8.bin` → 播到中段卡住/404 |
| 5 | 本地服务 `/viewer/sw.js` 返回 404 而非 HTML | 回退 SPA fallback 到「所有 /viewer/*」→ 复现 `unsupported MIME type` |
| 6 | `serve.cjs` 的 `/chunks` 过滤越界索引 | 去掉 `existsSync` 过滤 → 重现 10 次 `chunks/16.bin` 404 |

---

## 9. 文件清单与复现

| 文件 | 说明 |
|---|---|
| `runtime/4dv/serve.cjs` | 本地静态服务 + `/api/v1/viewer` + Range/COOP/COEP |
| `runtime/4dv/tools/fetch_assets.py` | 幂等下载 77 个文件（191 MiB） |
| `runtime/4dv/tools/relocalize.py` | 域名改写（含 `.orig` 备份） |
| `runtime/4dv/viewer/index.html` | 本地化入口页 |
| `runtime/gracia/serve.cjs` | 静态服务 + 复刻 `/header` `/chunks` 流协议 |
| `runtime/gracia/tools/fetch_stream.py` | 下载 header + 16 chunks + 音频（186 MiB） |
| `runtime/gracia/tools/build_page.py` | 由官方 HTML 生成本地页 |
| `verify/probe-site.cjs` | 通用运行时网络取证探针 |
| `verify/probe-4dv-interact.cjs` | 4DV 交互模式 / 双轴验收 |
| `verify/probe-gracia-offline.cjs` | Gracia 离线断言 / 双轴验收 |
| `verify/*-network.json` | 完整请求与控制台日志证据 |

```bash
# 4DV（两个 demo 已内置）
cd runtime/4dv && node serve.cjs          # :3002
# Gracia（Fashion 已内置）
cd runtime/gracia && node serve.cjs       # :3003
# 复验
node verify/probe-4dv-interact.cjs wedding 4dv-wedding
node verify/probe-gracia-offline.cjs
```

浏览器要求：Chrome / Edge 113+，WebGPU 可用（`chrome://gpu`）。本机实测环境 Windows 11 / Chrome 157 / **Intel Iris Xe 核显，无 NVIDIA 独显**。
