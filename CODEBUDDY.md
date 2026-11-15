# Web4D · 项目规范 / 核心约定（CODEBUDDY.md）

> 本文件在每次打开 web4D 项目时自动加载，作为跨会话的"项目记忆 + 规范"。
> 项目路径：`D:\HBuilderProjects\web4D`（与 `D:\HBuilderProjects\web3D` 平级、**完全独立**）

## 一、核心诉求（一句话）
用**软件/生成式 AI** 重构"物理相机阵列 + 4D 高斯训练"：产出可在浏览器中**自由拖拽（视角轴 × 时间轴）**的 4D 影像——
**零物理采集硬件、首期零重训练**。把"拍 4D"变成"生成 4D"。

## 二、技术路线（双线分期）
- **路线 A（一期·免训练直出）**：**单段单目视频 + 任意轨迹 → FreeOrbit4D 重拍出 N 路同步视角视频 → `.4dv` 封装 → 前端 (视角×时间) 拖拽**。
  代表：**FreeOrbit4D（首选：单视频输入、免训练、大角度 120–180° 稳定、附可编辑 4D Proxy）**、EX-4D、FL4N。**播放器本机核显可跑**，已用 `4D-Video-Demo` 验证；FreeOrbit4D 生成需 CloudGPU（≥46GB）。
- **路线 B（二期·4DGS 训练增强）**：4DAnyone 多视角 → FreeTimeGS 训练 4D 高斯。
  提供真 6DoF（任意位移/物体编辑/重打光）。需 CloudGPU（24–48GB 显存）。

## 三、关键决策（已与用户确认）
1. **独立项目**：不放在 web3D 内、不新增 web3D 菜单；自带播放器与资产管理。
2. **完全独立**：暂不与 web3D 打通（不回流模型库）。
3. **编排优先、Mock 占位**：先搭任务编排/UI/数据流闭环，AI 推理用 Mock 合成视频，GPU 环境后置。
4. **渲染源抽象**：播放器只认 `(view, time)` 索引，底层可换 视频矩阵 / 4DGS / Visionary，UI 不变。

## 四、技术栈约定
- 后端：FastAPI + SQLAlchemy Async + Pydantic v2 + Settings 动态配置（沿用 web3D 后端范式，但独立仓库）。
- 前端：React + TS + Vite + AntD + Zustand；API 走 camelCase。
- 渲染：Three.js（Demo 阶段）/ WebGPU（Visionary、Spark，性能向）。
- 容器格式：自定义 `.4dv`（manifest + 每视角视频 + 相机轨迹），支持 view×time 索引；参考 `.4dgs` / VVglTF / MIV-V3C。

## 五、目录结构与现状
```
web4D/
├── CODEBUDDY.md            # 本规范
├── docker-compose.yml      # 一键启动（backend + frontend）
├── docs/技术方案-v1.0.md   # 完整技术方案（备档）
├── backend/                # ★ FastAPI 后端（独立 venv：.venv）
│   ├── app/                # api/v1 · core · models · schemas · services/inference
│   ├── requirements.txt · Dockerfile
├── frontend/               # ★ React+Vite+AntD 前端（独立）
│   ├── src/pages/          # Dashboard / Studio / Pipeline / Player(真4D)
│   ├── public/demo/        # 3 个 360° 环绕视频（播放器视频矩阵占位）
│   ├── Dockerfile · nginx.conf · package.json
├── gpu-worker/             # ★ 真实重推理 Worker（4DAnyone / ZIP 资产）
├── docs/真实推理架构-v1.0.md
├── 4D-Video-Demo/          # 独立参考 Demo（已验证真 4D 双轴，可离线双击）
└── vendors/                # 开源 4D 高斯参考库（重建端 4DGT/4DGaussians/Instant4D/FreeTimeGS + 渲染端 Visionary/Spark；台账 vendors/SOURCES.md）
```

## 六、约定与红线
- 变量/函数用驼峰；提交前本地校验（后端 `/health`、前端 `tsc -b` 与 `npm run build` 通过）。
- 不在 web3D 代码库内做任何修改；web4D 的 TS/质量规则自成体系（不继承 web3D 红线）。
- 重型 AI 推理（EX-4D/4DAnyone/FreeOrbit4D）一律走适配层 + CloudGPU，禁止本机核显尝试。

## 七、本地运行
后端（独立 venv）：
  cd backend && ..\.venv\Scripts\python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
前端（dev，代理 /api → :8000）：
  cd frontend && npm install && npm run dev   # http://localhost:5173
一键容器（需 Docker）：
  docker compose up --build   # 前端 :5173，后端 :8000/api/v1

## 八、下一步
已落地标准化基座（2026-10-28，吸收 FastapiAdmin 的 SQLAlchemy 通用 CRUD 范式）：
- 后端通用 CRUD：`app/core/crud.py`(BaseService) + `app/core/router.py`(crud_router 工厂)，projects/assets/engines 均为薄封装；**新增资源 = 加一个薄路由**，不再重复写表格/列表接口（直接回应 web3D 后期大量重做的痛点）。
- 动态引擎注册表：`engine_adapters` 表 + `/api/v1/engines`，启动种子化 mock / freeorbit4d / cloudgpu；Studio 可运行时切换推理后端（即 Web4D 的「引擎动态控制」，类比 web3D 引擎绑定但可配置化）。
- 前端通用组件：`components/crud/{PageShell,DataTable,EntityForm}.tsx` + `api/crud.ts`(fetchPage)，Pipeline 已改用 DataTable；后续列表页统一复用。
- FreeOrbit4D 已写入技术方案 §2.6 与适配层桩（`FreeOrbit4DAdapter`），为本期首选真实生成器（需 CloudGPU ≥46GB）。
已落地：视角插值（V×T 矩阵视角轴连续交叉淡入，拖拽/自动环绕丝滑无跳变；纯图像混合免逐帧重渲染，即对比 4DGS 的核心体验优势；插值数学抽至 `frontend/src/lib/interp.ts`）。
已落地：FreeOrbit4D 适配层（FreeOrbit4DAdapter 真实 re-shot 编排 + 本地 CPU 占位验证；与 Mock 同 .4dv 契约→播放器/编排零改动切换；真实推理由 CloudGPU 容器内 FreeOrbit4D 二进制执行，见 adapter._run_real）。
已落地：播放器消费真实素材——main.py 挂 /outputs 静态目录，Player 新增 manifest 模式（下拉选项目→拉取 /outputs/<pid>/manifest.json→V×T 帧矩阵预载→复用 viewBlend 做视角轴+时间轴双线性交叉淡入，真实 FreeOrbit4D 素材丝滑渲染；后端逻辑零改动）。
已落地：ModuleRegistry 技术台账（modules+module_changelog 两表，复用 crud_router 薄封装；启动幂等种子回填 3 个已做功能；前端 /registry 页=每模块一页签展示 阶段/开源技术/可优化点/逐版本修复痕迹；另一个 agent 经 GET /api/v1/modules + /api/v1/module-changelog?module_id= 即可查询全部已开发内容与位置）。
【铁律】每完成一个功能或修复版本，必须同步把 模块/开源技术/可优化点/版本痕迹 写入台账（backend/app/api/v1/modules.py 的 SEED_MODULES 或 POST /api/v1/modules），并更新本文件「已落地」分区——保证跨 agent/跨会话痕迹可查、不错乱。

### 2026-10-28 · v0.2.0 源素材与真实生成输入
- 已落地：源视频上传（`POST /api/v1/projects/{pid}/source`）——校验 MP4/MOV/WebM/MKV 文件头与大小，随机文件名落 `storage/uploads/<pid>/`，登记 `source_video` 资产并经 `/uploads` 只读访问（`backend/app/api/v1/sources.py`）。
- 已落地：采集棚参数持久化（`GET/PUT /api/v1/studio/projects/{pid}/rig`）——机位数 3–48、半径、高度、orbit/spiral/dolly 轨迹、时长均有 Pydantic 边界；Studio 由硬编码改为可编辑并实时重绘 3D 机位环。
- 已落地：生成任务消费 rig 与源素材——引擎必须存在且启用；未显式传参时读取项目 `rig_config`；`views/duration/trajectory/radius/height` 全部进入适配器与 manifest；每次运行独立 `run_id` 输出目录与 `/outputs/<pid>/<run_id>/manifest.json`，不再覆盖旧产物；失败详情只入任务日志（`backend/app/api/v1/generation.py`）。
- 已落地：真实推理输出归一化——FreeOrbit4D 接收 `source_path/trajectory/run_id`，模型输出的图片帧统一转 `frames/vNNN_tTTT.jpg`；无源视频/无图片帧时明确失败（`adapter.py`）。
- 已落地：播放器按资产精确加载——项目→资产下拉，读取 `asset.manifest_path`，校验 manifest 结构；修复视频矩阵“暂停”未真正暂停；连续加载不同资产时用 `manifestToken` 重建循环并重置时间轴；管线资产行可带项目/资产参数跳转播放器。
- 已落地：生成源素材路径做 `resolve()` 父目录校验，阻止通用 Asset CRUD 写入 `../` 后把任意本机文件交给推理子进程。
- 已落地：部署修复——Nginx 增加 `/outputs`、`/uploads` 反代与 220MB 上传限制；Compose 增加数据库持久卷；后端 `.dockerignore` 排除 DB/storage/venv。
- 回归：`backend/tests/verify_crud_engines.py` 已隔离 DB 与 storage，覆盖上传、rig、独立生成、静态素材、禁用/未知引擎和路径穿越；前端 `tsc` 与 `vite build` 通过。
- 台账：新增 `studio-source-rig`、`generation-guard` 模块，并为 `freeorbit4d-adapter`、`player-consume-asset` 追加版本痕迹。

### 2026-10-28 · v0.3.0 真实 GPU 推理控制面
- 已落地：独立 `gpu-worker/` FastAPI 服务——提交任务、GPU 串行队列、状态/进度、取消、ZIP 资产下载；默认 `dry_run=false`，不得把模拟输出冒充真实模型。
- 已落地：`worker/runners.py` 的 4DAnyone runner——调用官方 `ant-research/4DAnyone` 的 `inference.py`，接收源视频与视角参数，收集 `videos/*.mp4` + `cameras.json`，生成 `web4d-4dv v0.3` video-matrix manifest。
- 已落地：后端 `RemoteGPUAdapter`——通过真实 HTTP 提交/轮询/流式下载，安全解压 ZIP，校验 video-matrix；新增 `4danyone` 动态引擎（Worker URL 配置后自动启用）。
- 已落地：生成接口改为 `202 + 后台 Task`——校验后立即返回，`_execute_generation` 独立 SessionLocal 执行；同项目 running 时 409；服务重启将遗留 running 标记为 interrupted。
- 已落地：`generation_runs` 不可变运行历史——每次生成独立 `run_id/status/progress/log/asset_id`，`GET /api/v1/generation/runs` 可查；Pipeline 新增运行历史表，不再覆盖旧任务记录。
- 已落地：播放器 video-matrix 模式——按 `view_details` 创建多路视频，仅主时钟 + 当前相邻两路解码，交叉淡入；旧 frames manifest 保持兼容。
- 已落地：真实 HTTP dry-run 闭环通过（上传源视频 → Worker 任务 → ZIP → `/outputs` → manifest + MP4）；dry-run 产物默认被后端拒绝，测试需显式 `WEB4D_ALLOW_DRY_RUN_WORKER=true`。
- 已落地：Playwright 浏览器 E2E 通过——创建项目、上传 `1.mp4`、选择 4DAnyone(dry-run)、6 视角生成、管线资产打开、播放器创建 6 个视频元素；视频 `readyState=4`，播放时钟 `1.5s / 5.0s`。
- 尚未验证：真实 4DAnyone 权重/GPU 运行、GVHMR/Wan2.2 安装、真实 `cameras.json` 与 4DGS 训练。选型与部署见 `docs/真实推理架构-v1.0.md`。

### 2026-10-28 · v0.4.0 CPU 2.5D 本地模式
- 已落地：新增 `cpu-preview` 引擎——OpenCV 解码源视频，按视角/轨迹做透视/平移/缩放视差，输出 view×time 帧矩阵；Studio 默认本地模式，CPU/GPU 可自由切换。
- 本机基准（i7-1360P，无 NVIDIA GPU）：6 视角 48 帧约 0.63s、12 视角 96 帧约 0.81s、24 视角 192 帧约 1.25s。
- 边界：`cpu-preview` 是 2.5D 预览，不运行 4DAnyone、不生成遮挡内容、不是真 6DoF；高质量资产仍需 4DAnyone GPU 模式。
- 回归：`backend/tests/verify_cpu_preview.py` 通过；CPU 模式生成、manifest、帧静态访问与 `generation_runs` 关联均已验证。
- 浏览器 E2E：CPU 默认模式 6 视角生成 48 帧，播放器实际请求 48 个 `/frames/v*.jpg`，时间轴 `1.7s / 5.0s` 正常推进。
- 已升级：CPU 2.5D 从整帧平移改为**分层视差**——多帧中值背景、运动差分前景 mask、前景/背景不同视差幅度、轻度锐化 + CLAHE；画面层次与视角差异明显增强。
- 性能：分层 mask 版 6/12/24 视角约 1.36/2.23/4.17s；接入 Depth Anything V2 Small 后改为逐像素深度 remap，实测约 10–12s（6 视角）/20s（24 视角，受 CPU 负载影响）。
- 已接入 Depth Anything V2 Small 量化 ONNX CPU 深度模型（约 27MB，`backend/scripts/download_depth_model.py`），CPU 模式用深度 nearness 做逐像素 displacement + 前景/背景合成；模型缺失自动回退运动 mask。manifest 记录 `depth_model`。
- 已落地：项目删除级联清理资产、任务、GenerationRun 与磁盘 uploads/outputs；新增根 `README.md` 快速启动与验证说明。

### 2026-11-15 · v0.5.0 本地 4DGS 渲染引擎（免训练 · 免独显）
- 已落地：`4dgs-viewer/` 独立渲染器——基于开源 **Visionary**（上海 AI Lab 等，Apache-2.0）的 **WebGPU + ONNX Runtime Web** 高斯泼溅引擎；`npm install && npm run dev` → http://127.0.0.1:3001/。中文 UI：时间轴滑杆 / 播放暂停 / 速度 / 重置视角 / 资产信息 / 自有 .onnx 加载。
- 已落地：4DGS 资产契约（Gaussian Generator）——`time[1]` → `gaussian_f16[N,10]` + `color_sh[N,48]` + `num_points[1]`，输出直写 GPUBuffer 不回读 CPU，WebGPU 端并行排序 + Splatting；**视角由相机矩阵决定、时间由 ONNX 推理决定**，符合本项目「渲染源抽象」约定。
- 已落地：免训练 4DGS ONNX 资产——`4dgs-viewer/tools/make_4dgs_onnx.py` 用纯 `onnx` 构图 `pos(t)=BASE+AMP_S·sin(2πt)+AMP_C·cos(2πt)`，24,000 个时空高斯基元、10.25 MB；**这是为验证引擎构造的程序化资产，不是视频重建的真实场景**，替换 .onnx 即可换真实模型。
- 已落地：`frontend/src/pages/Player.tsx` 增加「4DGS 渲染器 ↗」入口；`docs/4DGS渲染引擎与4DV.ai原理-v1.0.md` 记录 4DV.ai = FreeTimeGS 技术链路、开源替代清单与落地验证。
- 关键坑（详见 `4dgs-viewer/README.md`）：ORT 与 App 各建 GPUDevice 触发 `adapter is consumed` → `index.html` 注入 `GPUAdapter.prototype.requestDevice` 缓存 shim，零改 vendor 源码；ORT wasm 由 postinstall 复制到 `src/ort/`；原仓库 `vitest@4` peer 冲突用精简 package.json 规避；Git Bash 会把 `/models/...` 参数转成本地路径，须传完整 http URL；高斯尺度过大导致糊屏、App 异步 bbox 定位导致相机贴脸，均已修。
- 本机实测：Chrome 157 + Intel Iris Xe 核显（无 NVIDIA 独显），`shader-f16` 支持，24,000 基元 **51–60 FPS**；t=0/0.25/0.5 结构明显旋转，拖拽视角得到不同投影，手动定格 t=0.500 生效。截图 `verify/4dgs-cam-*.png`、`verify/viewer-v1-*.png`。
- 尚未验证：真实 4DGS 预训练 ONNX 资产（官方示例在 Google Drive，国内直连 502）、4DGS 训练产物导出、空间化音频。
- 台账：新增 `gs-viewer-4dgs` 模块（v0.1.0 / v0.1.1 两条版本痕迹）。

### 2026-11-15 · v0.6.0 真实 4DGS 资产本地化（4DV.ai + Gracia）
- 已落地：`4dv-local/`（:3002）——官方 viewer 前端 + 5 个 WASM + rocket(34s/7 段) / wedding(8s/2 段) 真实压缩 PLY 资产，191 MiB，**完全本地**。入口 `/viewer/rocket`、`/viewer/wedding`，需点 `Interact` 进入 3D 模式。
- 已落地：`gracia-local/`（:3003）——官方 PlayCanvas SDK + Fashion 红裙人物 `.mint`（header + 16 chunks，25s），186 MiB，本地复刻 `/header` `/chunks` 流协议，**外部请求 = 0**。
- 关键技术结论（运行时取证）：4DV 的 4D 不是浏览器跑 MLP，而是 `.c.ply` 里每 splat 六个 uint32（`packed_position/rotation/scale/color/**motion**/**time**`）+ `element chunk` 包围盒；5 秒一个时间窗由 `temporalTree_bg.wasm` 索引、`gsplatSorter_bg.wasm` 排序、PlayCanvas WebGPU 光栅化。Gracia 是 `header(base64 25928B) + 16×11MB chunks` 的私有流，SDK 另有 `openStatic()` / `local://` 支持本地整文件。
- 已落地：`frontend/src/pages/Player.tsx` 增「4DV 真 4DGS ↗」「Gracia 人物 4DGS ↗」两个纯 UI 入口（零逻辑改动）；`docs/真实4DGS资产本地化-4DV与Gracia-v1.0.md` 记录原理、格式、协议、合规边界、P0/P1/P2 与含阴性对照的验收判据。
- 实测：Chrome 157 + Intel Iris Xe 核显；4DV 拖拽后塔架/新人视角明显改变且 `videos: []`（排除 2D 预览），日志含 `updateTexture.motion` / `temporalTree.build window=25`；Gracia `0:14→0:20/0:25`、16 分片全 200、`EXTERNAL (0)` / `404 (0)`。截图 `verify/4dv-*.png`、`verify/gracia-offline-*.png`。
- 边界：**这是「镜像原厂播放器 + 演示资产」，不是把引擎搬进项目**；下一步 P1 需解析 `packed_*` 接入自有渲染源。资产版权归 4DV.ai / Gracia，仅本机技术验证，`.gitignore` 已排除，不得商用或提交公开仓库。
- 台账：新增 `4dv-local-mirror`、`gracia-local-mirror` 两个模块（各 v0.1.0）。

### 2026-11-15 · v0.7.0 真实 4DGS 解码 + 跨引擎转码（通宵迭代）
- **格式全解**：4DV `.c.ply` 每 256 splat 一个 28-float chunk AABB；6 个 packed uint32 位布局全部确定（`unpack111011` 11/10/11、`unpack8888`、smallest-three 四元数、`packed_time bits[11:21]=muT / [21:32]=log-σT`）。依据 `viewer/js/Be5bLcal.js @1935081` 原厂 WGSL 原文（抽取到 `verify/4dv-wgsl-extract.txt`）。
- **真值校准**：`verify/probe-4dv-truth.cjs` 用 Playwright `page.route` 注入 hook 到 blob worker（不改磁盘文件），抓原厂 WASM 解码后 6 个数组；`verify/verify_decode_truth.py` 8 字段 median_rel_err ≤ 2.1e-4，**10/10 ALL GREEN**，含 2 条阴性对照（位段错位 0.34175、muT 位移改回 12 → 0.51407）。
- **自有引擎出画面**：`decode_4dv_ply.py → .npz → make_real4dgs_onnx.py → 4dgs-viewer`；120,000 点 / **59–60 FPS** / 双人主体（肤色·白纱·头纱）可辨 / 零外部请求。四轮看图修复：SH DC 反算、过滤 cov>2.81 大 splat、IQR×4 主体聚焦、`Clip(dt,±0.2)` 防飞散。
- **UI**：`4dgs-viewer` 增资产下拉三选一（程序化 / 真实观赏版 / 真实严格版）+ `?model=` 参数；`Player.tsx` 增「真实 4DGS ↗」纯 UI 入口。
- **审计**：能力矩阵见 `docs/4DGS真实资产转码与能力矩阵-v2.0.md` §1；发现并修掉 `probe-final-clean.cjs` 里 4DV `click:false` 的**假绿**（只测了 2D 预览层）；确认 `Player.tsx:11-14,585-603` 仍只是 `<a>` 链接、**未注册成渲染源**（P0，触碰核心路径，需独立 PR 回归）。
- 台账：新增 `real4dgs-transcoder`（v0.1.0 / v0.1.1）。合规：真实资产版权归 4DV.ai，仅本机验证，`4dgs-viewer/.gitignore` 已排除 `real4dgs-*.onnx`。

### 2026-11-15 · v0.8.0 4DGS 正式接线为 Player 渲染源（P0 关闭）
- **v0.7.0 唯一遗留 P0 已关闭**：`Player.tsx` 四个 4DGS 入口原先只是 `<a target="_blank">`，主画布始终只由 `MATRIX_URLS` 驱动。本轮建立 `RENDER_SOURCES` 注册表（`:22`），新增 `gs` 模式；按钮由注册表生成，主画布切到内嵌 iframe（`:822-830`），**不再新开标签页**。
- **双轴统一**：宿主时间轴 `GS_LOOP=4` 与渲染器 `CYCLE_SECONDS=4` 对齐，每帧 `postMessage` 下发归一化 `t` 与环视角 `view`（`:405-432`）；宿主 2.0s → iframe `t=0.500`，`view=0.25` → 相机 `[0,1.2,4.2]→[4.2,1.2,0.001]`（精确 90°）。`activeMode`（`:92`）让 JSX 与渲染循环共用同一个回落值，避免「按钮没了但画布还隐藏」的半接线。
- **渲染器宿主桥接**：`4dgs-viewer/src/web4d-boot.ts` 增 `?embed=1` 模式，隐藏自身 UI、禁用本地时钟，处理 `frame / resetView / ping` 并回 `ready / error`；`index.html` 加 `body.embed` 样式。视角直接写 `cam.positionV`（避免每帧日志刷屏），宿主视角不变时不接管相机，保留 iframe 内原生 6DoF 拖拽。独立窗口模式零改动。
- **揪出 3 个假绿/假红**：① `ping` 在 ONNX 加载途中误报 `ready` → 加 `viewerReady` 闸门，只有模型加载完成才回 ready；② 探针直接写 `el.value` 未更新 React 受控 input 的 value tracker，`onChange` 根本没触发 → 改原型 setter；③ 相机位移被误判为视角驱动，实际来自模型加载完的 `applyCamera` → 基线改为加载完成后取，判据升级为必须绕到 90°。另修假红：`gl.readPixels` 恒 0（Three.js 未开 `preserveDrawingBuffer`），改截屏取真实像素。
- **验收**：`verify/probe-player-gs.cjs` 9/9 全绿（四种源齐全 / 无新标签页 / iframe 嵌主画布 / 无提前 ready / 120000 点真渲染 / 时间驱动 / 视角驱动 / 自动环绕 `0.25→0.42` / 新增 console error·404·外部请求全 0）。截图 `verify/player-gs-*.png` 已逐张看图确认双人白纱主体及 90° 侧面。**阴性对照**：临时注释注册表 gs 项 → 按钮消失、iframe 不挂载、画布 `visible`、`litRatio=0.9997` 且其余三源无回归；恢复 gs 项后该探针变红（退出码 1）。
- **回归**：`frontend npm run build`、`4dgs-viewer vite build`、`py_compile modules.py`、`node --check ×4`、四播放器清洁度 `consoleErrors=0 404=0`、embed 独立冒烟全通过。
- **新发现（非本轮引入，列 P2）**：主前端仍请求 `fonts.googleapis.com / fonts.gstatic.com` 的 Poppins 字体，不满足完全离线；`:8000` 上是另一项目后端，本前端 `/api/v1/projects` 与 `/api/v1/generation/tasks` 返回 404（播放器有 catch 兜底，不影响渲染）。
- 交付：`docs/4DGS渲染源接线与宿主桥接-v2.1.md`（能力矩阵 / 协议 / 假绿复盘 / 9 项判据 / 阴性对照 / 复现命令）、v2.0 文档 P0 标记关闭、`4dgs-viewer/README.md` 增内嵌模式节、台账新增 `gs-render-source`、`start-4dgs.bat` 增主播放器提示。改动前三个核心文件备份在 `verify/*.pre-*.bak`（本项目当前无 git 仓库）。

后续深化：真实 GPU 主机联调 4DAnyone、Depth Anything/MiDaS CPU 深度视差增强、RBAC(二期)、帧/视频按需预取与 LRU、Playwright 视觉验证。

### 2026-11-15 · v0.8.1 三真实采集资产内嵌主画布（「两者都要」）
- **反转 v0.8.0 决策**：v0.8.0 把 4DV/Gracia 标为「故意不注册、只留独立窗口」。用户复核选择**「两者都要**」——保留自研引擎作技术演示，同时把三个真实采集资产（4DV 火箭 / 4DV 婚礼 / Gracia 时装）接进 Player 主画布直接呈现真实效果。
- **接线**：`RENDER_SOURCES` 扩到 7 种，新增 `dv-rocket / dv-wedding / gracia-fashion`，均 `kind:"embed"` + `embedUrl` 指向本地镜像 `:3002 / :3003`；`isVendorEmbed = kind==='embed' && mode!=='gs'` → rAF 顶部 `return` 跳过宿主绘制与双轴下发、双轴控件条件隐藏、`mountRef` 画布 `invisible`、主画布加原厂 `iframe`（宿主只挂不绘制、不接管时间/视角轴）。自研 `gs` 仍走 `postMessage` 双向协议（区别于三原厂源）。
- **真实效果保证**：4DV 默认显示 2D 预览层，`4dv-local/serve.cjs` 在 `?autostart=1` 时于 `</head>` 注入 `AUTO_SCRIPT` 轮询自动点击 `Interact` 进入真 3DGS（绕开预览层，不改原厂文件）；已实测火箭 ~7s 进入 3DGS 模式（splat 场景 + 轨道拖拽）。
- **自研引擎定位**：标题标注「4DV 婚礼转码实验，画质弱于原厂」，明确为实验性技术演示，不与真实资产混淆。
- **验收**：`verify/probe-player-vendor.cjs` 四源按钮齐全 + iframe 挂载 + `externalRequests=0`（全本地）；阴性对照 `verify/probe-negative-control.cjs` 移除 `dv-rocket` → 按钮与 iframe 同时消失（`NEGATIVE_PASS=true`），恢复后转红（`ROCKET_BUTTON_PRESENT=true`）；`verify/probe-autostart-rocket.cjs` 确认 `autostart` 命中并进入 3DGS。截图 `verify/player-vendor-*.png`、`autostart-rocket.png` 已逐张看图确认三真实源进主画布。
- **交付**：`docs/4DGS渲染源接线与宿主桥接-v2.1.md` 升 v2.2（结论反转 / 能力矩阵 / §2.4 内嵌机制 / §5.4 验收 + 阴性对照）、台账 `gs-render-source` 增 v0.1.1、`start-4dgs.bat` 更新主画面板提示。
- **探针依赖提醒**：本机 `playwright` 不在 `verify/` 同级，运行前 `NODE_PATH=/d/HBuilderProjects/web3D/node_modules`（或指向含 playwright 的目录），且需 Chrome + `--enable-unsafe-webgpu`（无头沙箱无 GPU 时仅验证接线，真实 splat 需桌面）。

### 2026-11-15 · v0.8.2 战略定调：iframe 保持 + 自研突破 + 开源研究
- **用户定调（不可动摇）**：① iframe 借壳（原厂播放器内嵌）保持、先让他们播放；② 在自研渲染器 `:3001` 上自研突破真实 4DGS 渲染；③ 把行业开源代码拿下来研究。
- **核实**：`vendors/` 已是 6 个完整 git 克隆（Visionary=`:3001` 底子 Apache-2.0 / Spark MIT / FreeTimeGS AGPL / 4DGaussians / 4DGT / Instant4D），`SOURCES.md` 为真源台账。
- **突破关键**：Visionary 的「4DGS 渲染」本质也是 ONNX 驱动（Gaussian Generator 契约，每帧输出 `[pos,scale,rot,color,op]`），不直接解码 `.c.ply` 时间维；官方 `onnx-export/` 提供导出示例 → 合法且可达的高质量路径。

### 2026-11-15 · v0.8.3 本地真渲染突破：真实高斯进自研引擎（避免 iframe 伪真实）
- **病根定位**：真实婚礼 ONNX 糊，是 `verify/make_real4dgs_onnx.py` 的「降级参数」（`sigma_clamp=2.0` 时间门控×28 塌成静态云 / `dt_clamp=0.2` 砍运动 / `max_scale=0.05` 滤细节 / 低采样 + `span=8` 截时间轴），**非引擎**。引擎契约 `gaussian_f16[N,10]+color_sh[N,48]+num_points` 本身正确，改参数即可，不动引擎。
- **婚礼 HQ**（`?model=hq`）：`real4dgs-wedding-hq.onnx` 40 万点，`--span 11 --start -1.2 --dt-clamp 100 --sigma-clamp 0 --max-scale 0`。onnxruntime 真跑：可见点随 t 变化 66k→86k→65k（真 4D 门控）、位置单调漂移 1.29（运动还原）、无 NaN。
- **火箭 HQ**（`?model=rocket`）：火箭 7 段 `.c.ply` 系**同一静态场景的 LOD/流式切片**（bbox 相同、motion p50=0、非时间帧），`sigmaT` 65% 恒显 + 35% 紧门控 → 4D 靠外观门控演化。全 7 段聚合 80 万点、`span=81 start=-50` 覆盖 muT -50~31s，`real4dgs-rocket-hq.onnx`（339MB）逐点漂移 8.07 连贯、越界 0.2%→0%、无 NaN。
- **Player 接入**：`GS_MODELS` 加 `hq`（婚礼 HQ）+ `rocket`（火箭 HQ）并默认 `hq`；`verify/probe-gs-hq-rocket.cjs` 验证 gs iframe src=`?model=hq`/`?model=rocket`，**仅 `:3001` 不触达原厂端口**。
- **Gracia 时装（诚实结论）**：`metadata.json` 明确 `fileType={type:"mint",version:6}`、`renderer={type:"rigel",version:4}`、分片头 `SANT\x01` → **神经体渲染体积视频，非高斯**，与自研高斯引擎范式不兼容，无法像 `.c.ply` 直接转 ONNX；本地真渲染需从解码帧重做 3DGS 重建（研究级 + IP 风险）。故改名「Gracia 时装（原厂·非高斯）」诚实保留原厂 iframe。
- **交付**：文档升 v2.3（§9 本地真渲染突破）、台账 `gs-render-source` 增 v0.1.2、`verify/` 新增 `rocket_seg/*.npz`+`rocket-full.npz`+`probe-gs-hq-rocket.cjs`+`player-gs-*.png`。**视觉 A/B 待用户桌面 WebGPU 确认**（沙箱无 GPU）。


### 2026-11-15 · v0.8.5 播放器布局重构 + 倒立真因（opencvCorrection 多转 180°）

- **布局（用户指定）**：左侧栏可折叠 —— `AppLayout` 加 `collapsed` 状态 + `localStorage['web4d.sidebar.collapsed']` 持久化，宽 240↔68，折叠态只留图标（`title` 兜底）与右上「展开」圆钮，`transition-[width]` 平滑。
- **播放器页重构**：删除 `h1 4D 播放器` 与大段说明（用户红框划掉），**渲染源页签置顶**；工具条统一 `h-8/text-xs` 单行（窄屏才换行）；播放器面板 `flex-1 min-h-0` 吃满剩余高度（1156×781，原 60vh=540）；双轴控制条从工具条移到面板底部独立一行，不再和被拖拽。
- **画布不变形**：`Player.tsx` 的 2D 绘制缓冲从固定 `720×720` 改为跟随容器宽高比（`DW = 720×w/h`，上限 1600），几何以短边 `R` 为基准；视频/帧序列改用 `blitCover()` 保宽高比居中裁切。修前球是椭圆、面板越宽越扁。另加 `ResizeObserver` 监听画布容器 —— 折叠侧栏**不触发** `window.resize`，否则 WebGL canvas 保留旧宽度被拉伸。
- **倒立真因（数据没错，引擎多转 180°）**：`vendors/Visionary/src/app/GaussianModel.ts:179-188` 对模型恒乘 `diag(1,-1,-1)`（OpenCV 系修正），而 4DV 资产是 Y-up（`settings.json` 相机 `position[0,40,120]→target[0,40,0]` 同高平视）。四步证据：① 离线 Y-up 投影正立（`rocket-engine-cam.png`）② `sim-coord-system.cjs` 数值复刻证明 `VIEWPORT_Y_FLIP` 不能删（删了更倒）③ 代入 `diag(1,-1,-1)` 塔顶 `ndc.y` 翻负 ④ `--model-opencv` 重渲与现场截图吻合（`rocket-model-opencv.png` 实锤）。
- **修法**（不改 vendor 源码）：`4dgs-viewer/src/web4d-boot.ts` 的 `FIX_TABLE` + `fixModel()`。GaussianModel 路径每帧 `syncTransformToGPU()` 会用 TRS 重算并覆盖 `pc.transform`，故只能改 `rotation`（`D × RotX(π) = I`）；低层 PointCloud 路径直接 `setModelTransform`。`?fix=auto|none|flipY|flipZ` 现场对比，宿主 `:5180/player?fix=` 透传内嵌引擎，面板加「坐标校正」下拉。
- **关于骨骼动画库（用户提问）**：4DGS 是显式高斯基元，无网格拓扑/骨骼/蒙皮权重，three.js `SkinnedMesh`、Mixamo、GLB 骨骼**不能直接驱动**；动态语义来自 FreeTimeGS 的逐点运动 `pos0+motion·(t−muT)` + 时间门控，属「体积视频」，与骨骼动画正交。骨骼驱动高斯（GaussianAvatars/Animatable Gaussians/SuGaR）是研究级方案（需 SMPL-X 拟合 + 多视角），不在当前迭代范围。rocket 资产的"动"本就来自原厂 34s **相机动画**（`cameraAnim` 样条 `[-251,40,48]→[0,40,270]→[0,40,260]→[250,40,48]`），复刻样条是下一步 P1（现为匀速绕 Y）。
- **交付**：`frontend/src/layout/AppLayout.tsx`、`frontend/src/pages/Player.tsx`、`4dgs-viewer/src/web4d-boot.ts`、`4dgs-viewer/index.html`、`verify/render_onnx_preview.py`（`--model-opencv`）、`verify/sim-coord-system.cjs`、`verify/probe-player-layout.cjs`、文档 §11 v2.5 + 研究格式 §6.5。桌面 GPU 视觉确认仍待用户。

### 2026-11-15 · v0.9.0 原生 4D GPU 求值 + 开源技术明细

**战略判断（写入 docs/4DGS渲染器技术路线与标准方案-v1.0.md）**
- 3DGS 有通用标准（`.ply`/`.spz` v4/`.sog`/`KHR_gaussian_splatting` 已 ratified）；**4DGS 没有**——"None yet. Proprietary containers."，MPEG 155 次会议刚征集动态测试素材（2026-10-15 截止），提案征集未启动。
- 诊断出方向偏离点：`4dgs-viewer/src` 32,254 行里自研仅 436 行（1.4%），124/125 文件与 Visionary 逐字节相同；而我们**用 ONNX 解释器每帧重算 `pos(t)`**（`make_real4dgs_onnx.py` 把 3 行公式编成 Mul/Add/Exp 计算图）。数学对、执行引擎错。

**开源明细（用户要求「开源明细号」）**
- `vendors/NOTICE`：逐仓库列版本锚点/许可证/运行时是否引用，标红 **FreeTimeGS=AGPL-3.0（强传染）**、**4DGT=CC BY-NC（禁商用）**。
- `4dgs-viewer/src/UPSTREAM.md`：上游 `76a2b93`、改动清单逐文件、升级流程、改动代价评估。
- `4dgs-viewer/scripts/check-upstream.mjs`：一条命令同时报「上游落后多少 commit」「我们改了哪些文件」「AGPL/NC 红线自检」。注意 grep/diff 退出码 1 是有结果不是失败，`execSync` 要取 `e.stdout`。

**原生 4D 实现（本轮核心）**
- `preprocess.wgsl`：`Time4D` struct + `gaussian_motion`(group1/binding5) + `uTime4D`(group3/binding2) + `eval_time4d()`；主 kernel 在 `read_gaussian_pos_opacity` 后应用 `pos0+motion*(t-muT)` 与 `w=exp(-0.5dt²/σT²)`。
- 附加式设计：`enabled==0` 直接返回原值，静态资产零开销；静态也须绑 dummy motion buffer（layout 必须给满 binding）。
- `gaussian_preprocessor.ts` 加 16B time uniform + dummy buffer + `packTime4D`；`point_cloud.ts` 加 `motionBufferGPU`/`setMotionBuffer`/`setTime4D`；`gaussian_renderer.ts` 透传 1 行。
- 数据契约：motion.bin 每点 3×u32=12B（`[m.xy][m.z,muT][sigmaT,0]`），Python pack / WGSL unpack / 校验脚本三方一致。
- 烘焙：`make_real4dgs_onnx.py` 加 `--native4d`（ONNX 退化为静态基准，`time` 改常量 initializer 以适配 `staticInference` 空 feeds）与 `--motion-out`。

**验收（CPU 复现 GPU 公式）**
- 400k 婚礼 / 11s：活跃点 75,925→63,399（波动 28.9%），可见点 bbox_y 全程 ±0.5，最大位移 1.15。
- 阴性对照：`sigmaT=0` → 活跃点恒 400,000 且位移 0；`motion=0` → 门控照常变化但位移 0。**两项因素独立，证明不是巧合。**
- 数据量：motion.bin 4.58MB vs 每帧推理传输 46.4MB。

**踩坑**
- 判据一开始统计「所有点」的位移，得出 max=10.22 判失败；实际被门控剔除的点不进渲染。改成只看 `w>=gate` 的可见点后 max=1.15。**判据必须与渲染路径一致**。
- `wgsl_reflect` 把 `if (a % b) == 0u {` 误判为语法错误（按 C 风格处理 `if (`），实际 WGSL 合法、Tint 能过；上游原版同样写法。校验时做等价改写即可，不改上游。
- 沙箱无 WebGPU（`requestAdapter` 返回 null），WGSL 编译与拖动流畅度仍需真机确认。

### 2026-11-15 · v0.9.1 原生 4D 挂载失败修复（getModels 不含 pointCloud）

**现象**：`:3001/?model=wedding4d` 画面已渲染（静态点云可见），但弹「加载失败：原生 4D 挂载失败：拿不到 device 或 pointCloud」，时间轴显示「无动画时间」。

**根因（两处，都是取错对象）**
1. `app.getModels()` 返回 `ModelInfo` —— `model-manager.ts:57-68` 显式 map 出 7 个字段（id/name/visible/pointCount/isDynamic/modelType/colorMode/colorChannels），**pointCloud 被剥掉**。要拿 `ModelEntry.pointCloud` 必须用 `getFullModels()` 或 `getModelWithPointCloud(modelType)`。
2. device 只走 `app.gpu.device` 单路径；`gpu` 与 `renderer.device` 是两个不同的私有字段，`initWebGPU_onnx` 的 ORT 共享/独立分支下不一定同时存在。

**修法**
- `waitForPointCloud()`：轮询 `getFullModels()`（80ms 间隔 / 5s 上限），优先挑 `modelType==='onnx'`，并打印每轮的模型清单便于定位；覆盖 ONNX static 路径注册晚于 `await loadONNXModel` 的时序。
- device 双路径：`app.renderer.device ?? app.gpu.device`（renderer 的 device 与 pointCloud 的 buffer 必然同源，优先）。
- 错误信息带诊断：`device=ok / pointCloud=null / models=0` 而不是笼统一句话。
- 点数容错：`numPoints` 取引擎 `maxPoints`（可能按 buffer 尺寸放大），不再要求与 motion.bin 严格相等 —— 少则尾部补零（motion=0 & sigmaT=0 → 永久静止，安全），多则截断。
- **降级不致死**：`attachNative4D` 失败不再冒泡到 boot 的 catch（那样会弹致命错误框、`viewerReady` 不置位），改为 catch 后记 `native4dError`，状态栏显示「就绪（静态基准）· 原生 4D 未挂载：…」，静态模型仍可看。

**复核结果**：`time4d` 透传链完整（`gaussian_renderer.ts:305` 每帧 `pc.getTime4D()` → `dispatchModel` → `packTime4D` → 16B flush）；shader 门控 `w < gate_threshold` 的 early return 与上游 `opacity < 0.02 return` 先例一致（`preprocess.wgsl:439-441`），不会破坏 sorter；`gateThreshold` 默认 0.02 与上游阈值对齐。

### 2026-11-15 · v0.9.2 倒立真因（校正矩阵写成单位阵）+ 模型朝向旋转工具 + Gitee 仓库

**倒立真因：不是坐标系数据错，是校正矩阵写错**

五步取证：
1. `wedding_settings.json`：`camera.position [0,1.5,6] → target [0,1,0]`、fov 50 → 标准 Y-up，与火箭一致；
2. `render_onnx_preview.py` 标准 Y-up 投影 → **正立**（裙摆朝下、花艺在两侧）→ 数据没问题；
3. 同数据 `--model-opencv`（diag(1,-1,-1)）→ 裙摆翻上、人物倒挂 → **与用户截图结构一致**；
4. `grep -c getGaussianModels renderer/gaussian_renderer.ts` = **0** → `app.renderer` 是 `GaussianRenderer`，旧 A 分支（GaussianModel）**恒空**；
5. `grep GaussianModel onnx-manager.ts` = **空** → ONNX 走 DynamicPointCloud，从不创建 GaussianModel → 引擎那层 `diag(1,-1,-1)` 在 ONNX 路径**根本不参与**。

配合 `point_cloud.ts:59-64`（`pc.transform` 初值 = identity）→ **旧 `FIX_TABLE.auto.mat` 写的是 identity，等于把 identity 再写一遍**。日志照打「已应用」，画面纹丝不动。火箭/婚礼一直倒立都是这个原因。

**修法**
- `mat` 语义订正：直接写进 `pc.transform` 的最终矩阵，不再乘引擎 D。
- `auto` 改为 `diag(1,-1,1)`（纯上下镜像，抵消引擎多翻的一次 Y，人物仍正面）；`diag(1,-1,-1)` 保留为 `rotx180`（画面正立但从背面看）。
- 不再经 `getModels()`（返回 ModelInfo，剥掉了 pointCloud）→ 改用 `getFullModels()` 拿 `entry.pointCloud`，并在 `attachNative4D` 拿到 pc 的当帧就应用。
- 加 `fixApplied` 标志：只应用一次，避免 60/600/2000ms 重试冲掉用户手动旋转。

**新增旋转工具**（侧栏「模型朝向」）
- 预设 `原样 / X180 / Y180 / Z180` 一键命中；三轴 ±90° 微调（左乘 = 绕世界轴）；复位；实时角度行。
- 自研 4×4 列主序乘法 `mul4` + `axisRotation`，不引依赖。
- 诊断接口 `__web4dDumpTransforms()` / `__web4dSetPreset('x180')`；就绪时自动 dump 一次。
  **dump 打印的是渲染器每帧真正读到的 transform，不是"以为写进去的值"** —— 这是朝向问题最快的证据。

**验证**
- `verify/check-rotation-math.mjs` 15 项全过，含「X+90°×4 = identity」「预设正交性」「auto 只取反 Y」，以及**阴性对照**（故意用行主序乘法必须与列主序结果不同，否则测试无区分力）。
- `render_onnx_preview.py` 加 `--gain`（密集场景默认 0.32 会过曝成白块，婚礼用 0.06~0.12）与无输入 ONNX 支持（native4d 把 time 烘成常量）。

**Gitee 仓库（https://gitee.com/kk357924266/web4D）**
- 本地初始化 git → `git reset origin/master`（远端已有 Initial commit + Apache-2.0 LICENSE，保留历史）→ 提交 `742263f`。
- **301 文件 / 3.7 MB**（原目录 4.3 GB）。边界：只提交源码/配置/文档/脚本；排除 `node_modules`、`dist`、`.venv`、所有 `*.onnx|npz|bin|ply|webm|mp4|wasm`、`vendors/*/`、`4dv-local/`、`gracia-local/`、`4D-Video-Demo/`、`verify` 截图与中间产物、`.workbuddy/`。
- README 重写：两条主线、快速启动、**从仓库重建资产的三条命令**、开源合规红线表、仓库结构、验证、已知限制。
- push 失败：Gitee 存的 OAuth token 过期（403），需本地更新凭据后 `git push -u origin master`。

### 2026-11-15 · v0.9.3 `.4dgs` 容器规范 v0.1（P2 IR + P4 标准化）
- **先回审 P1**（不允许跳过）：重跑 `check_native4d.py` 与 §11.2 同值（活跃点 75,925→63,399、位移 1.15）。同时修正一处判断错误——「按 `w(t)` 剔除」**已在 shader 完成**：`preprocess.wgsl:474` 在 `w<gate` 时 `return`，早于 `:625` 的 `atomicAdd(keys_size)`，故被剔除点不占排序/绘制槽位。P3 真正剩余的是「LOD 分级 + `CHNK` 时间分块」。
- 已落地：`spec/4dgs-container-v0.1.md`——32 B 头（magic `"4DGS"` / vmaj vmin / flags / N / shDegree / posEnc / timeEnc / alignLog2 / t0 / duration / nSec / tocOff）+ 32 B×n TOC（fourcc / codec / raw / stored / offset u64 / crc32）+ 64 B 对齐 section。三条硬原则：**超集不新造**（3D 解码器忽略时间 section 得到 `t=μt` 的合法静态场）、**静态零损失**（f32 原样，不量化）、**时间通道=GPU 精度**（f16，可字节级重组 `motion.bin`）。
- 已落地：`tools/4dgs/4dgs_ref.py`（Python 参考编解码器，`pack/unpack/motionbin/dump/verify`）+ `4dgs-viewer/src/io/4dgs_container.ts`（浏览器侧**独立** TS 解码器，自带 CRC32 表、`DecompressionStream` 解压、`toMotionBin()`）。
- 已落地：`verify/check_4dgs_container.py` 13 项全绿——可重现（两次打包 sha256 同）、`POS0/COV6/OPAC` **逐位相同**、`SH0C` 最大误差 `4.88e-04`（f16 ulp 内）、容器 → `motion.bin` **逐字节相同**（4,800,000 B）、剥掉时间通道仍可读、**7 项阴性对照全拒绝**（CRC/截断/num_points+1/未知 fourcc/codec=2/flags 单向/三元组残缺）。
- 已落地：`verify/check_4dgs_ts.mjs` 双实现对照——文件 sha256、TOC 全字段、`motion_bin` sha256、`pos0/opac/sh` 字节 sha256 全等；婚礼 400k 与火箭 800k 两个资产均通过。**只有一份实现时任何布局都能"跑通"，双实现对得上才算规范确定。**
- 体积：婚礼 400k **19.25 MB vs ONNX 177.60 MB（9.2×）**；火箭 800k **33.46 MB vs 355.20 MB（10.6×）**，且火箭 `MOTN` 全零 → deflate 后 0.00 MB（验证「每 section 独立压缩、省 >5% 才压」策略有效）。
- **新陷阱（写进规范 §6.3）**：从降级基线 ONNX 反算时间通道会被钳制值污染——`native4d-wedding.onnx` 的 `INV_SIGMA2` 有 **92.9%** 取值精确落在 `[0.5, 50]` 两端（sigma clamp 痕迹），反算 `σT∈[0.141,1.414]`，而 `motion.bin` 真实 `σT` 中位 **0.045** → 门控宽 3 倍以上，画面退化成"几乎静止的云"，且不报错不花屏。参考实现加了两道闸：落边界比例 >30% 即告警并要求 `--motion`；`--static-only` 显式产出 3D 降级容器。实测婚礼告警 / 火箭静默（连续分布），区分度清晰。
- 文档：`docs/4DGS渲染器技术路线与标准方案-v1.0.md` 新增 §12（回审结论 / 容器决策表 / 体积表 / 验收 / 陷阱 / 未完成清单）；README 增 `spec/` `tools/4dgs/` 与验证命令；`.gitignore` 增 `verify/out/` 与 `*.4dgs`（二进制派生物不入库）。
- **未完成**：引擎直接读 `.4dgs`（需给 `PointCloud` 加外部属性缓冲入口，核心路径，须独立 PR + 真机回归）；`zstd` / 位置量化 / `SPZ4` 生成 / `CAMT` 样条细则（规范 §10 Q1–Q5）；真机 GPU 三项确认；Gitee push（token 过期 403）。

### 2026-11-15 · v0.9.4 跨平台导入（P2 完成：`.ftgs.ply` 直映 + 逐帧序列拟合）
- **事实核查先行**：读 `vendors/FreeTimeGS/README.md`「FTGS PLY layout, version 1」+ `src/export_ftgs_ply.py`，确认该框架**已公开可移植格式与求值公式**（`pos=xyz+velocity·dt`、`α=max(sigmoid(opacity)·exp(-0.5(dt/exp(log_duration))²),1e-4)`），与我们的容器语义同构，只差「归一化时间↔秒」标量。**结论：各平台兼容不需要发明中间层，站到开源社区血统最正的那一支上即可。**
- 已落地：`tools/4dgs/ftgs_ply.py`——自研 binary PLY 读写（零依赖）+ `.ftgs.ply` v1 ↔ `.4dgs` 双向映射（logit↔线性、log-scale↔线性、wxyz↔xyzw、`time·D`、`exp(log_duration)·D`、`velocity/D`）+ 特征分解反解 Σ 实现可逆导出；CLI `import/export/info`。
- 已落地：`tools/4dgs/sequence_fit.py`——逐帧 3DGS PLY（4DGaussians `time_XXXXX.ply` / 4DGT / Instant4D）→ 加权矩估计反解 `motion/muT/σT`（μt=加权时间质心、motion=加权 LS 斜率、σt²=加权二阶中心矩，无初值无迭代）+ 静态属性取每点最可见帧；拆出纯数组核 `fit_kinematics()` 便于内存内做采样密度实验。
- 已落地：`verify/check_platform_import.py`——A 直映（POS0/OPAC 误差 0）、A′ **公式一致性**（容器公式 vs FreeTimeGS 文档公式，9 时刻×2 万点，`max|Δpos|=1.5e-3`）、A2 真实资产闭环（婚礼 400k `.4dgs→.ftgs.ply→.4dgs`：POS0/MOTN/MUT0/SGMT/SH0C **逐位相同**、Σ `1.7e-7`、motion.bin 逐字节）、C 序列拟合（motion 0.02%/μt 0.02%/σt 1.1%）、C2 帧数扫描、C3 真实资产采样律、D 四项阴性对照（帧序打乱 σt 367.8%／时长单位误用 μt 偏 1.495s／`time_units=seconds` 拒绝／opacity 二次 sigmoid Δ=0.237）。
- **两条被数据推翻的估计**：① σt 可辨识需 **12 帧**（K=6→49%、K=8→14.4%、K=12→1.3%），`MIN_FRAMES_FOR_SIGMA` 由 6 改为 12，低于直接拒绝；② 序列拟合真限制是**采样密度**：真实婚礼 σT 中位 0.045s/时长 11s，K=16（帧间隔 0.688s）σt 误差 31.7%、motion 100%，K=256（0.043s）才降到 1.4% → **K ≳ 4×duration/σt**。「逐帧导出再压 4D」掉质量是采样没含信息，不是算法不行。
- 规范补强：`spec/4dgs-container-v0.1.md` 新增 §5.2 **SH 列序**（通道块优先，与 3DGS PLY 逐列相同，可整块 memcpy；反例：系数优先会静默错色且无法被校验发现）、§7.1 **平台支持矩阵**（L0 直映／L1 拟合／L2 不支持，含 Gracia 明确 L2）、§7.2 `.ftgs.ply` 字段映射与两处刻意不照抄（`opacity_floor` 留渲染侧、`use_velocity=0` 写零而非省三元组）、§7.3 采样律、§7.4 可辨识性硬边界；§8 增判据 F/G/H 与阴性对照 E8–E11；§9 增「只读 README 字段表独立实现，未复制 AGPL 代码」；§10 增 Q8–Q10。
- 回归：三套脚本全绿（容器 / 双实现 / 平台导入）+ `4dgs-viewer npx tsc --noEmit` 通过。
- **未完成**：跨引擎读通 demo（把 `.ftgs.ply` 喂 FreeTimeGS 自带 `player/`，格式已对齐未跑）；`SPZ4` 自动生成（Q8）；import 自动校验采样律（Q9）；引擎直读 `.4dgs`（核心路径）；真机 GPU 三项；Gitee push（token 过期 403）。

### 2026-11-15 · v0.9.5 跨引擎读通（把判据的一端换成第三方）+ 发现 TSOG v1
- **先回审上一步，找到判据体系的结构性盲区**：v0.9.4 的 A2 判据「真实资产 `.4dgs → .ftgs.ply → .4dgs` 往返五个字段逐位相同」看似很硬，但**两端都是我们自己的代码**，对同一 header 字段若有相同误解，往返照样逐位相同。**闭环只能证明自洽，不能证明正确。**
- **做法**：`vendors/FreeTimeGS/player/src/ftgs.js` 是纯 ES module（`parseHeader`/`readFTGS`，只依赖 `Blob`/`DataView`），**不需构建前端、不需 GPU**，可直接在 Node 里 import。新增 `verify/check_ftgs_official_player.mjs`：官方解析器读我们的 `.ftgs.ply`，与容器解码逐点比。判据 P1–P8 + 阴性对照 E0–E2。
- **抓到 1 个画面级真缺陷**：导出时照抄 FTGS 训练侧 `min_duration 0.02`（归一化时间）。官方播放器做 `duration = max(header.min_duration, exp(log_duration))`，而真实 4DV 资产整体落在其下——婚礼 400k 有 **79.6%** 活跃点 `σt/D < 0.02`（中位 `0.004125`，被抬宽 **4.85×**）、火箭 800k 有 **48.3%**。后果：**该灭的点一直亮**，`max|Δα|` = **0.997 / 0.982**（α∈[0,1]），且不报错、不花屏、自身闭环全绿。修法：`min_duration` 语义是「该文件允许的最短 duration」，写真实归一化下限即可（播放器只校验 `>0` 且 finite）；修复后 `被钳 0%`、`max|Δα|` 降到 **1.27e-5 / 8.65e-6**（降 4.8 万倍）。
- **抓到第 2 个缺陷**：`σt <= 0`（容器契约「恒活跃」）原来写成 `log(max(σt/D, 1e-8))` → 读回 σ≈1e-8 → 该点从「全程可见」退化成「只在 μt 闪一下」。修法：写哨兵 `1e6`（门控恒 1），导入端按阈值 `1e5` 还原为 `0`。构造 1200 点三分区样本（`σt=0` 100 个 / 真实窄窗 700 个 / 烘焙哨兵 `6e4` 300 个）验证 `SGMT` **逐字节往返**，P7b「恒活跃点仍全片可见」0/100 失效。
- **自己的 3 条判据口径错（假红）**：P5 协方差逐元素相对误差取 max → `4.8e-2`，正确口径 Frobenius 归一化 = `2.8e-7`（被放大的都是接近 0 的非对角项）；P8a 位置逐点相对误差 → `4.5e-3`，正确口径「绝对差/bbox 对角线」= `6.85e-6 %`；P8b alpha 相对误差 → `100%`，正确口径绝对差 = `1.27e-5`。**相对误差在零点附近没有定义**，凡可过零的量必须用「绝对差/该量自然尺度」。
- **阴性对照 E1 阈值也是拍脑袋**：最初写「被钳 ≥50%」，火箭只有 48.3% 于是假失败。改为「被钳 >10% **且** max rel >1」（1/10 图元行为错误肉眼必见），两资产都过。**阈值要由「是否构成系统性失真」定，不是由某个样本的数字反推。**
- **重大外部发现：TSOG v1 存在**。`vendors/FreeTimeGS/player/docs/TSOG-SPEC.md` = TSOG Version 1，Specification release **1.0.0（2026-10-12）**，OpsiClear-4DGS 独立维护（Apache-2.0），带 MUST/MUST NOT/SHOULD 条款，规定「Xiaomi v4 Gaussian encoding 的受支持子集 + 播放默认值 + 内嵌音轨」。其 §6.3+§7 时间模型与本容器**逐项同构**（`center↔μt/D`、`sigma↔σt/D`、`baseAlpha↔OPAC`、`velocity↔MOTN·D`、`position↔POS0`）——**独立团队、完全不同的编码，表达同一个数学结构**，是对容器时间模型最有力的外部佐证。
- **它不推翻容器，而是改变定位**：TSOG 的属性图必须**无损 WebP(VP8L)**，但 `scales`/`sh0` 走 **codebook（≤256 级）**、`means` 16 位、`quats` 8 位/分量 → **必然有损**。故：**`.4dgs` 做母版（authoring/验收基准），TSOG v1 做分发（小、有生态）**，与 `.spz` 之于 glTF 同理。
- **三个已记档的坑**：① opacity 三种表示并存（`OPAC` 线性 / `.ftgs.ply` logit / TSOG `A/255` 线性且**明文禁止 sigmoid**）；② TSOG quats 不是四分量（省略绝对值最大分量，A 通道 252..255 记省略下标，缺失由 `sqrt(1-Σkept²)` 还原）；③ TSOG 是 **Y-up**，导出时**不能套渲染侧 `FIX_TABLE`（`diag(1,-1,1)`）**——那是显示补偿，不是资产属性，混用会整体上下翻转。
- 规范同步：`spec/4dgs-container-v0.1.md` 新增 §1 TSOG 行、**§6.4 `min_duration` 陷阱**、§7.1 矩阵 TSOG 行（L1 导出）、**§7.5 母版/分发两层关系**、§8.1 判据 I/I′/I″、§8.2 阴性对照 E12/E13、§8.3 复现命令、§9 TSOG 合规声明、§10 Q11–Q13。路线文档新增 §14。
- 回归：容器验收 / 双实现 / 平台导入 / 跨引擎（婚礼+火箭+sigma 边界）四套全绿，`4dgs-viewer` `tsc --noEmit` 退出码 0。
- 未完成：TSOG 导出器（条款已核对，Pillow `webp=True` 但需强制 VP8L；核心是 codebook 聚类 + quats 省略分量编码）；引擎直读 `.4dgs`/`.ftgs.ply`（需 `PointCloud` 外部属性缓冲入口，核心路径）；P3 LOD+`CHNK`；真机 GPU；Gitee push。

### 2026-11-15 · v0.9.6 TSOG v1 导出器（母版 → 分发，官方 CLI 做容器层判据）
- **承接 v0.9.5 的发现**：TSOG v1 不是"知道了就算"，必须接一个动作。「让别人读我们的格式」成本在别人身上，不现实；**「我们把资产输出成别人已经在读的格式」**成本在我们身上、一次投入长期受益。故 `.4dgs` 继续做母版（无损/逐位判据），`.tsog` 做分发（小/有生态）。
- 已落地 `tools/4dgs/tsog_export.py`：ZIP(STORE) + `meta.json` + 9 张无损 WebP(VP8L)。means 走 signed-log 域 16 位；scales/sh0 走 codebook；quats 走「省略绝对值最大分量 + A=252..255」；timeline 两图 R=center/G=sigma；temporal.means 两图 RGB=velocity。**对 `SH0C > 3 列`的资产显式拒绝**（shN 未实现），不静默丢高阶 SH。
- 已落地 `verify/check_tsog_export.py`：**两层判据**——容器层直接 `subprocess` 调官方 `tools/validate-tsog.mjs --require-profile`（**不是我们写的代码**）；数值层用 Pillow 解码 WebP 后**按规范公式**还原 7 类属性与容器原始 f32 比（官方 CLI 明说 `pixels were not decoded`，这层没人替我们做）。判据 T1–T10 + 阴性对照 E14–E18，两资产全绿。
- 实测：婚礼 400k **19.25 MB → 8.11 MB（42%）**、官方 PASS、位置 `0.0008%` 对角线、尺度中位 `0.48%`、Σ `6.19e-3`、α `1.57e-3`、σ 中位 `0.34%`、恒活跃 44,984（11.25%）最差门控 `0.9658`；火箭 800k **11.35 MB**、官方 PASS、Σ `5.33e-3`、σ 中位 `0.28%`。
- **五个坑（都有前后数字）**：
  ① **省略分量必须非负**——解码端 `sqrt(max(0,1−Σkept²))` 天然只给非负，编码端只做 `w>=0` 不够；「绝对值最大分量为负」的点会被翻成镜像旋转，真实资产 Σ 直接 **0.66 → 6.2e-3**。小样本测不出来（对称协方差解出 `w=1`、`omitted=w`）。
  ② **codebook 必须覆盖值域**——Lloyd 最小化 MSE 会丢稀疏端点，SH DC 只覆盖到 `±1.55` 而真实到 `±1.88`（偏色 **17.7% → 1.38%**）。每次迭代后强制首尾 = min/max。
  ③ **codebook 必须裁掉死中心**——分位初始化造空簇，`scales` 只有 3 个唯一值时 256 项里 **253 项没人用**，索引变成 `{0,85,171}`，白占 meta 且让「索引越界」阴性对照无法触发（第一批 E2 就是这么假绿的）。
  ④ **σ 上限不能用分位截断**——`σ/D` 双峰（中位 0.0041、尾部 5454），99.9 分位把上限拉到 1e4，绝对精度变 0.18，4.6 万窄窗点被压成 0（σ 相对误差 **94.8% → 0.34%**）。改用「4σ ⇒ exp(−0.5/16)=0.969 等价常亮」。
  ⑤ **σ 上限必须随 center 范围自适应**——TSOG §6.3 允许 center 越界；火箭 μt 到 **−50s** ⇒ center −1.47、dt_max 2.47，写死 σ=4 时最差门控只有 **0.827**。改 `gate_sigma = max(4, 3.3·dt_max)`。
- 规范：§7.1 矩阵 TSOG 改「已实现」、**§7.5 全面重写**（五个坑 + σ 表达边界 + 两资产实测表）、§8.1 判据 J/J′、§8.2 阴性对照 E14–E18、§8.3 复现命令、§9 合规（声明 TSOG 自身基于 Xiaomi v4、本仓库不分发其代码/资产）、§10 Q11 标完成 + 残余（shN）。路线文档 §15；README 增「母版/分发两层」与命令；`.gitignore` 增 `*.tsog` `*.ftgs.ply`。
- 回归：容器 / 双实现 / 平台导入 / 跨引擎×2 / TSOG（婚礼+火箭+sigma 边界）全绿，`tsc --noEmit` 退出码 0。
- 未完成：`shN`（band 1–3，centroids+labels+palette）；TSOG 全量属性校验需浏览器 WebGL2；引擎直读 `.4dgs`/`.ftgs.ply`（`PointCloud` 外部属性缓冲入口，核心路径）；P3 LOD+`CHNK`；真机 GPU；Gitee push。

### 2026-11-15 · v0.9.7 插件化：把「能渲染」补成「别人用得起来」
- **先把成熟度摆清**：容器/跨平台导入/TSOG 分发/原生 4D 求值都已有第三方或逐位判据（资产层，护城河在这里）；但**接入层是 0**——内嵌只是一个写死资产表的页面 + 3 条 postMessage。用户要的「作为插件融入其他系统」差的正是这一层，所以本轮只做这一层，不动渲染核心。
- **改造前的 5 个硬伤（都带证据）**：H1 资产表硬编码 `web4d-boot.ts:14-64`；H2 协议只有 `frame/resetView/ping` 且无 requestId/无回执/无超时（旧 `:504-532`）；H3 `postMessage(...,'*')` 只校验 `e.source===window.parent`、不校验 origin（旧 `:471-474`）；H4 无能力协商；H5 无 dispose/进度/降级契约。
- 已落地 `4dgs-viewer/src/embed/`：`protocol.ts`（协议单一真源，**零 import** 以便 Node 直接编译单测）、`bridge.ts`（播放器侧：origin 三道闸 + 版本 + 回执 + 事件 + 1Hz stats）、`host-sdk.ts`（`Web4DPlayer`：状态机 / Promise 化命令 + 超时 / 宿主时钟 / dispose）、`web4d-element.ts`（`<web4d-player>`：Shadow DOM + 内置控件 + 降级 slot，**基类惰性取**以免 SSR import 崩）、`index.ts` + `vite.sdk.config.ts` + `npm run build:sdk` → **34.9 KB 零依赖 ESM**。
- 协议三条硬决策：**D1 资产是构造参数不是运行时命令**（引擎 ONNX/pointCloud 生命周期不能热替换，切资产走整页重载，SDK 把它包成 `load()` 的 Promise）；**D2 `frame` 是状态覆盖不是事件**（幂等可丢、无 requestId、无 ack，否则 60fps = 60 次 ack 风暴）；**D4 版本精确相等**（宽容解析会把不兼容变成"能跑但卡"，最难查）。
- **验收抓出 2 个 SDK 真 bug（都是"永远转圈且无报错"型）**：① `resolveConnect` 一进来就清 `connectWaiter`，capabilities 先到而 asset 还没来时 waiter 被永久丢弃 → `create()` 永不 resolve；② 握手超时按 `state` 判断，而播放器会先自发 `ready` 把 state 置成 ready → 「不回应 hello」的播放器让 `create()` 永不超时。修法：resolve 需 capabilities+ready **两件齐**；超时判据改成「有没有拿到 capabilities」，与 state 无关。
- **兼容窗口**：老宿主（`frontend/src/pages/Player.tsx` v0.8.x）发的裸帧没有 `v` 字段，若直接判非法，老宿主表现是**画面卡住且无任何报错**。故 `validateHostCommand` 对「缺 v」按 v1 处理并 warn 一次（**v 存在但不等于 1 仍判 `E_VERSION`**，兼容 ≠ 放任）；同时给 `Player.tsx` 补 `v:1`。回归确认旧路径：`t 0.000→0.500`、camPos `[0,1.2,4.2]→[4.2,1.2,0]`、console error 0。
- **能力集不许夹带状态**：`native4d: !!native4dPC` 在 hello 时刻恒 false（motion 还没挂载），而 `ready.asset.backend` 又说 native4d —— 宿主看到自相矛盾的徽章。改成静态能力（native4d=true 表示"支持"），"这次实际走了哪条路"由 `backend` 回答。
- 播放器侧改造：`web4d-boot.ts` 用 bridge 替换内联监听；新增 `resolveAsset()` 支持 `?asset=&motion=&duration=` **宿主注入**（`.duration` 缺失时 warn，因为 `t*duration` 换算错了画面上看不出来）；新增 `captureCanvas()`（rAF 内 `createImageBitmap`，**抽样检测空帧**，空则抛 `E_SNAPSHOT_BLANK` 而不是给一张透明图）；新增 `progress` 五阶段上报。
- 验收：`verify/check_embed_protocol.mjs` **50/50**（字面量夹具钉死线上形状 + 10 条拒绝矩阵 + 回执义务表 + 数值口径 + 事件校验 + URL 构造 + 5 条阴性对照）；`verify/check_embed_runtime.mjs` **34/34**（真 iframe / 真 postMessage / 真 Shadow DOM；4 条故障模式替身 noack→E_TIMEOUT、v2→E_VERSION、nohello→E_TIMEOUT、nowebgpu→E_NO_WEBGPU；origin 白名单成对判据「0 条回包 vs 有回包」；真播放器 `?asset=` 注入在**真机 GPU** 上 ready 24000 点；元素 Shadow DOM 隔离用「宿主 18px / 内部 4px」客观断言）。
- 判据踩坑：`frames().find(url.includes('embed-mock.html'))` 会命中**主 frame**（它的 query 里就含这个字符串），读到一堆 undefined 使判据恒假；阴性对照的载体页用了 `embed-mock.html` 自己当宿主，它启动就把 ready 发给自己的 parent（顶层页 parent 是自己）→ 凭空多一条 ready 使判据假红。两处都记进注释。
- 文档：`docs/4DGS插件化与宿主嵌入-v1.0.md`（成熟度表 + 5 硬伤 + 四档选型 + 协议/时序/状态机 + 安全 + 性能 + **三层护城河** + P1/P2 清单 + 判据与阴性对照表 + 未验证项）；README 增「作为插件嵌入其它系统」与两条验收命令；`.gitignore` 增 `4dgs-viewer/dist-sdk/`。
- 未完成：`snapshot` 取到真图（只有"取不到要报错"这条路径验过）；同页多实例压测；`IntersectionObserver` 自动暂停；`poster`；资产托管 + 签名 URL 的 `GET /api/embed/{id}`；`shN`；引擎直读 `.4dgs`（需 `PointCloud` 外部属性缓冲入口，核心路径，独立 PR）；Gitee push（token 过期 403）。

### 2026-11-15 · v0.9.8 修 start-4dgs.bat 双击闪退（CRLF + 纯 ASCII 两条硬约束）
- 现象：双击 `start-4dgs.bat` 报 `'latting'` / `'ly)'` / `'4DV'` 不是内部或外部命令 + `此时不应有 &&`，窗口闪退。服务本身没坏（3002/3003 单独起都是 HTTP 200）。
- **根因用四格对照实验分离出来**（UTF-8/LF × 中文/ASCII 四种组合各跑一次最小样本）：
  `UTF-8+LF` 最惨（`chcp 65001 >nul` 被切成 `chcp 6` + `5001`）、`ASCII+LF` 也坏（`echo 中文` 被切成 `echo 中` + `文测试` 当命令）、`UTF-8+CRLF` 正常、`ASCII+CRLF` 正常。
  → **CRLF 是硬要求**（cmd 不把裸 LF 当行尾，整份文件被拼成一行再切碎）；**纯 ASCII 是第二道保险**（非 ASCII 让读取指针按"字符数"而非"字节数"推进，导致后续行从中间被截断）。
- 原文件恰好是 UTF-8 + LF，两个坑全中。
- 另一处独立错误：第 12 行用 `\"` 当转义。cmd 的转义符是 `^`，`\"` 只是字面反斜杠+引号，嵌套 `cd /d ... && node ...` 的引号必然配错 → 改成 `start /d DIR`，路径全相对、零嵌套引号。
- 重写要点：纯 ASCII + CRLF；`start /d` 代替 `cd &&`；preflight（node / 四个依赖文件 / 端口占用）；端口已被占用就 `[SKIP]` 复用而不是再起一份（`--strictPort` 让真正的端口冲突明确报错，不偷偷换端口）；启动后**轮询 4 次 × 5s 打印逐服务 `[OK]/[FAIL]` 状态表**；三条出口（node 缺失 / 依赖缺失 / 正常）全部 `pause`，失败路径不再闪退；`timeout` 在 stdin 被重定向时会失败，回落 `ping -n 6` 延时。
- **写注释时踩到两个新坑（均已修，并写进文件头的 4 条硬规则）**：① `rem` 不"藏"cmd 元字符，解析器在任何命令执行前就按 `&`/`|`/`<`/`>`/`^` 切分，注释里写 `cd /d x && node a.js` 会**真的执行** `node a.js`，写 `<dir>` 会变成重定向；② `if (...) else (...)` 块内 echo 出现圆括号（哪怕 `^)` 转义）会让括号配对错乱，而这条只在 `DOWN>0` 分支才执行 —— 正常测试全绿也发现不了。
- 判据：新增 `verify/check_bat_lint.py` **19/19**（13 项结构判据 + 6 条阴性对照：LF 行尾、非 ASCII 字节、`\"` 转义、原件必须通过防恒真、注释含 `&&`）。判据自身也修过两次假红：`=="\"`（比较末字符是否为反斜杠）是合法写法，不能一刀切判 `\"`。
- 实测：正常路径 **4/4 OK（1 轮 5s 就绪）**；失败路径（把 Gracia 换成必失败命令）正确输出 `[FAIL] Gracia original :3003` 且不崩 —— 正好覆盖上面那个只在罕见分支炸的括号 bug。
- 中文说明外置 `README-START.txt`（UTF-8 BOM + CRLF，记事本双击不乱码），bat 内不再出现任何非 ASCII 字符。

### 2026-11-15 · v0.9.9 单窗口启动 + 下拉美化（顺手修回 ping 兼容）
- **启动器改成单窗口**：原来用 start 开 4 个控制台，四个任务栏按钮、切来切去才知道谁报错，关窗还要靠人力数、漏一个下次就撞端口。新增 `tools/dev-server.mjs` 做多路复用：一个终端里 spawn 四个子进程，输出按 `[3001]`/`[3002]`/`[3003]`/`[5180]` 前缀汇总，Ctrl+C → SIGTERM 全体 + 1.5s 后 SIGKILL 兜底。
- 三个"共享终端"专属的坑：① **两个 vite 都会清屏**，后启动的把先启动的日志擦干净 → 显式传 `--clearScreen false`；② vite 检测非 TTY 不着色 → `FORCE_COLOR` 按 `stdout.isTTY` 决定，**日志重定向到文件时绝不能写 ANSI 色码**；③ vite 的进度刷新是 `\r` 覆盖式写入，按行切分必须把**单独 `\r`** 也当分隔符，否则整屏日志挤成一行。
- `start-4dgs.bat` 退化成薄壳（纯 ASCII + CRLF 不变），逻辑搬走后 bat 层只剩"查 node / 转调启动器 / 异常 pause"。
- **下拉全面换皮，零逻辑改动**：新增 `frontend/src/components/ui/Select.tsx` 包装原生 `<select>`，value/onChange/disabled/aria 全部透传。处理四个原生默认行为：系统箭头割裂（`appearance-none` + 自绘 chevron，focus 时旋转）、展开列表白底黑字（`[&>option]` 强制暗色）、长名称硬裁（`truncate` + `title`）。`appearance-none` 会**丢掉浏览器给的原生最小宽度**，占位文字被挤到只剩几个字 —— 补 `min-w-[8.5rem]`。
- 工具条改成「数据源组 + 播放控制组」两个浅底容器，三个下拉加图标（文件夹/立方体/层叠）区分身份；播放按钮的 `⏸` emoji 换内联 SVG；复选框 `accent-primary` 着色；占位态靠 `data-empty` 属性弱化（纯展示标记，不碰状态）。
- `4dgs-viewer/index.html` 的 select 同步换皮（粗野主义配色：方角、1px 边、focus 黄框、data URI 箭头）。**data URI 里的 `#` 必须写成 `%23`**，否则整条声明被当颜色值解析失败。顺带修了「▶ 播放」被倍速下拉挤成竖排两字（`white-space: nowrap` + 倍速下拉 `flex: none`）。
- **修回一个静默回归**：`frontend/Player.tsx` 在 iframe `onLoad` 发 `{type:'ping'}` 探活，但协议 v1 重构时漏了这个类型 → bridge 回 `E_UNSUPPORTED`，宿主徽章一直显示「未连接：unknown type: ping」，**而画面完全正常**。补 `HostPing`（免回执，`ACK_REQUIRED.ping === false`），bridge 收到后若已就绪就补一条 ready。判据 `A9`/`A10` + `C1/C2` 的条数从 11/2 更新为 12/3。
- 判据：`verify/check_bat_lint.py` 重写为**两层**（bat 外壳 8 项 + 启动器 9 项 + 8 条阴性对照，含"去掉 --clearScreen 必须变红""重新出现开窗写法必须被抓"）→ **25/25**；`check_embed_protocol.mjs` → **52/52**。
- 诊断记录（不下结论）：`/player` 里 4DGS iframe 曾截图卡在「初始化 0%」，实测 iframe 内部 `statusLine` 已是「就绪 · 400000 个高斯基元」，只是截图撞上加载瞬间；`?model=hq&embed=1` 单独打开正常出画。iframe 挂载瞬间会刷一批 `postMessage ... recipient origin 5180` 警告（contentWindow 还是 about:blank，origin 继承宿主），**不是断链** —— 时间条从 6.6s→6.9s→9.9s 持续变化即证明宿主驱动生效。

