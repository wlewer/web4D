"""模块技术台账（ModuleRegistry）：跨 agent 可追溯的功能 / 开源技术 / 版本修复痕迹。

- 通用 CRUD 基座提供 modules 的 列表/详情/创建/更新/删除；
- `seed_modules` 在启动时幂等回填已落地的功能模块（含逐版本修复痕迹），
  任何 agent 经 `GET /api/v1/modules` 即可知道「上次开发了什么、用什么技术、在哪、修过什么」，
  避免跨会话/跨 agent 时开发痕迹错乱、无从查询。
"""
from fastapi import APIRouter
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.crud import BaseService
from app.core.router import crud_router
from app.models.models import Module, ModuleChangelog
from app.schemas.schemas import ModuleCreate, ModuleOut, ModuleUpdate

service = BaseService(Module, ModuleOut)
router = crud_router(
    "/modules",
    ["modules"],
    service,
    ModuleCreate,
    ModuleUpdate,
    ModuleOut,
    order_by=Module.created_at.asc(),
)


# 内置种子：回填本会话已落地的功能模块（阶段 / 开源技术 / 可优化点 / 逐版本修复痕迹）
SEED_MODULES: list[dict] = [
    {
        "key": "player-view-interp",
        "name": "播放器视角插值",
        "stage": "landed",
        "description": (
            "V×T 矩阵视角轴连续交叉淡入，拖拽/自动环绕丝滑无跳变；"
            "纯图像混合免逐帧重渲染——对比 4DGS 的核心体验优势。"
        ),
        "open_source_tech": {
            "libs": ["three", "canvas2d"],
            "note": "插值数学抽至 frontend/src/lib/interp.ts（viewBlend 纯函数）；渲染链路用离屏双缓冲 offA/offB 混合",
        },
        "optimization_notes": "时间轴亦可交叉淡入；可上 WebGPU；帧预取与 LRU 缓存。",
        "changelog": [
            {
                "version": "v0.1.0",
                "summary": "视角轴相邻视图 alpha 交叉淡入，消除整数视图硬跳变",
                "tech_notes": "新增 frontend/src/lib/interp.ts(viewBlend)；Player 渲染链路改双缓冲混合；tsc -b 零红线",
            },
        ],
    },
    {
        "key": "freeorbit4d-adapter",
        "name": "FreeOrbit4D 适配层",
        "stage": "landed",
        "description": (
            "单目视频 + 轨迹 → N 路 re-shot → .4dv；"
            "CloudGPU 容器跑真实二进制，本机 CPU 占位仅验证编排/契约（不冒充模型推理）。"
        ),
        "open_source_tech": {
            "libs": ["FreeOrbit4D"],
            "note": "backend/app/services/inference/adapter.py FreeOrbit4DAdapter；_run_real 调容器内二进制；_build_manifest 统一 .4dv 契约真源",
        },
        "optimization_notes": "真实 GPU 推理(≥46GB)；路线 B 4DGS 真 6DoF；轨迹采样参数化（rig_config 轨迹驱动）。",
        "changelog": [
            {
                "version": "v0.1.0",
                "summary": "FreeOrbit4DAdapter 真实 re-shot 编排 + 本地 CPU 占位；与 Mock 同 .4dv 契约",
                "tech_notes": "adapter.py 重写；config 增 freeorbit4d_bin/freeorbit4d_sample；generation 路由与播放器零改动",
            },
            {
                "version": "v0.1.1",
                "summary": "生成接收源视频、轨迹与 run_id；真实输出图片归一化为 manifest 帧名",
                "tech_notes": "adapter.py 新增 source_path/trajectory/output_key；_collect_real_frames 将输出图片转为 frames/vNNN_tTTT.jpg；无源视频时明确报错",
            },
        ],
    },
    {
        "key": "player-consume-asset",
        "name": "播放器消费真实素材 + /outputs 静态路由",
        "stage": "landed",
        "description": (
            "main.py 挂 /outputs 静态目录；Player 新增 manifest 模式："
            "选项目 → 拉 .4dv → V×T 帧矩阵预载 → 视角轴+时间轴双线性交叉淡入。"
        ),
        "open_source_tech": {
            "libs": ["fastapi StaticFiles", "canvas2d Image"],
            "note": "/outputs 静态挂载（backend/app/main.py）；Player manifest 模式复用 viewBlend",
        },
        "optimization_notes": "帧 LRU 缓存；WebP/AVIF 编码；按需懒加载。",
        "changelog": [
            {
                "version": "v0.2.0",
                "summary": "播放器按资产 manifest 精确加载；视频矩阵暂停真正暂停解码",
                "tech_notes": "Player 读取 asset.manifest_path 并支持资产下拉；manifest URL 归一与结构校验；videosRef 同步 play/pause；卸载时释放图片与 Three 资源",
            },
            {
                "version": "v0.2.1",
                "summary": "修复连续加载不同资产时旧 total/时间轴状态残留",
                "tech_notes": "manifestToken 纳入 Player 渲染 effect 依赖；每次加载成功强制重建渲染循环并重置时间轴",
            },
            {
                "version": "v0.3.0",
                "summary": "新增 video-matrix 播放：同步解码相邻两路视频并交叉淡入",
                "tech_notes": "manifest v0.3 render_mode=video-matrix；Player 根据 view_details 创建视频元素，主视频提供时钟，仅活跃相邻两路参与解码；保留 frames 模式兼容旧资产",
            },
            {
                "version": "v0.3.1",
                "summary": "补真实播放器时间轴 seek，支持拖动当前视频/帧矩阵时间",
                "tech_notes": "Player 增加 duration 状态与 seekRef；拖动 slider 同步所有视频 currentTime；manifest/frames/video 三种模式共用时间轴",
            },
            {
                "version": "v0.1.0",
                "summary": "静态路由 + manifest 模式，真实 FreeOrbit4D 素材丝滑渲染",
                "tech_notes": "main.py 增 StaticFiles 挂载；Player 增 manifest 模式 + 项目下拉",
            },
            {
                "version": "v0.0.1",
                "summary": "修复：同一项目重复运行生成触发 UNIQUE(project_id,stage) → 500",
                "tech_notes": "generation.run_generation 改 upsert 复用 generate 任务行",
            },
            {
                "version": "v0.0.0",
                "summary": "标准化基座闭环（CRUD/引擎路由/分页信封）",
                "tech_notes": "verify_crud_engines.py 单脚本永久回归闸门；清理死字段 GenerationRequest.source；page/page_size 防御钳制",
            },
        ],
    },
    {
        "key": "studio-source-rig",
        "name": "源视频摄取与采集棚参数",
        "stage": "landed",
        "description": (
            "项目内上传单目源视频并登记为 source_video 资产；"
            "虚拟采集棚的机位数、半径、高度、轨迹与时长持久化到项目 rig_config，"
            "供生成任务直接消费，而不是前端展示参数。"
        ),
        "open_source_tech": {
            "libs": ["FastAPI UploadFile", "Pydantic v2", "React File API", "Three.js"],
            "note": "backend/app/api/v1/sources.py 与 studio.py；文件头校验 MP4/MOV/WebM/MKV，随机文件名防覆盖；/uploads 只读静态路由",
        },
        "optimization_notes": "断点续传、ffprobe 提取真实时长/分辨率、上传进度、源素材删除与配额。",
        "changelog": [
            {
                "version": "v0.1.0",
                "summary": "打通源视频上传与采集棚参数保存，Studio 参数可编辑并持久化",
                "tech_notes": "sources.py 新增上传接口；studio.py 新增 GET/PUT 项目 rig；RigConfig 增边界与 duration/trajectory 枚举；Studio 3D 环随参数更新",
            },
        ],
    },
    {
        "key": "cpu-preview-engine",
        "name": "CPU 2.5D 本地预览引擎",
        "stage": "landed",
        "description": (
            "无 NVIDIA GPU 时的本地可交互预览：OpenCV 解码源视频，按视角/轨迹做"
            "透视平移视差，输出 view×time 帧矩阵；不运行生成式模型、不做真实 6DoF。"
        ),
        "open_source_tech": {
            "libs": ["OpenCV", "NumPy", "Pillow"],
            "note": "backend/app/services/inference/adapter.py CPUPreviewAdapter；engine key=cpu-preview；本机 i7-1360P 可运行",
        },
        "optimization_notes": "可换 Depth Anything/MiDaS ONNX 做深度层视差；当前是整帧变换，复杂遮挡会失真；不适用于高质量 4D 资产验收。",
        "changelog": [
            {
                "version": "v0.1.0",
                "summary": "新增 CPU 2.5D 预览引擎，无 GPU 可从源视频生成 6/12/24 视角帧矩阵",
                "tech_notes": "OpenCV VideoCapture 解码、中心裁剪 512、视角透视/缩放/轨迹位移；manifest v0.3 frames；Studio 增加 CPU/GPU 引擎切换与质量提示",
            },
            {
                "version": "v0.1.1",
                "summary": "CPU 模式浏览器端到端验证：48 帧请求、时间轴推进正常",
                "tech_notes": "Playwright：创建项目→上传源视频→默认 cpu-preview→管线完成→播放器 48 帧请求；i7-1360P 6 视角约 0.63s",
            },
            {
                "version": "v0.1.2",
                "summary": "CPU 2.5D 升级为分层视差：多帧中值背景 + 运动前景 mask + 轻量锐化/CLAHE",
                "tech_notes": "前景/背景使用不同视差幅度并遮罩合成；无深度模型；6/12/24 视角约 1.36/2.23/4.17s；仍非生成式 4D",
            },
            {
                "version": "v0.1.3",
                "summary": "接入 Depth Anything V2 Small 量化 ONNX CPU 深度，深度 nearness 调制前景 alpha",
                "tech_notes": "新增 backend/app/services/inference/depth.py；模型约 27MB，HF 镜像下载脚本；缺失自动回退运动 mask；深度版 6/12/24 视角约 4.24/4.90/7.09s；manifest 记录 depth_model",
            },
            {
                "version": "v0.1.4",
                "summary": "CPU 深度升级为逐像素 displacement remap，视差更连续",
                "tech_notes": "cv2.remap 以深度 nearness 生成 map_x/map_y；前景/背景不同位移；修复 cv2.remap interpolation 参数；6 视角约 10–12s、24 视角约 20s",
            },
        ],
    },
    {
        "key": "real-gpu-worker",
        "name": "真实 GPU 推理 Worker（4DAnyone）",
        "stage": "in_dev",
        "description": (
            "把 4DAnyone 等重推理从 Web4D API 进程剥离为独立 GPU Worker："
            "任务提交、排队、轮询、取消、ZIP 资产包下载；主引擎为 Apache-2.0 的 4DAnyone，"
            "单卡 4090 约 22GB，输出多视角 MP4 与 cameras.json。"
        ),
        "open_source_tech": {
            "libs": ["4DAnyone", "FastAPI", "httpx", "zipfile", "PyTorch"],
            "note": "gpu-worker/worker；官方仓库 ant-research/4DAnyone；manifest v0.3 video-matrix；dry-run 默认关闭且后端二次拒绝",
        },
        "optimization_notes": "真实 GPU 主机尚未接入：需安装官方权重、GVHMR/Wan2.2，验证 121 帧输入、24 视角显存与耗时；后续将轮询改为回调/队列与进度流。",
        "changelog": [
            {
                "version": "v0.1.0",
                "summary": "GPU Worker 控制面、4DAnyone runner、RemoteGPUAdapter 与视频矩阵 ZIP 资产落地",
                "tech_notes": "新增 gpu-worker/ FastAPI 服务；POST /v1/jobs + GET 状态/artifact/cancel；backend RemoteGPUAdapter 提交源视频、轮询、安全解压并校验 manifest；本机 dry-run 真实 HTTP 闭环通过",
            },
            {
                "version": "v0.1.1",
                "summary": "收紧真实产物安全与误报边界",
                "tech_notes": "artifact 改流式下载；校验 view video/cameras_file 为相对且存在；Worker dry_run 默认 False，后端默认拒绝 dry-run 产物；4DAnyone 视角数必须被 6 整除",
            },
            {
                "version": "v0.1.2",
                "summary": "4DAnyone 的 cameras.json 位姿写入 view_details，并增加输入视频校验",
                "tech_notes": "Worker 将 camera_to_world/K/pitch/yaw 写入 JobView.pose；real 模式用 ffprobe 校验 1080p+ 竖屏/121 帧；manifest 保留 cameras_file",
            },
            {
                "version": "v0.1.3",
                "summary": "真实 4DAnyone Runner 的 CLI/视频收集/相机位姿契约已用伪官方输出测试",
                "tech_notes": "新增 gpu-worker/tests/verify_real_runner.py；模拟 videos/00..05.mp4 + cameras.json + metadata.json，验证 6 views、video 文件、pose 与 cameras_file",
            },
        ],
    },
    {
        "key": "generation-guard",
        "name": "生成任务输入校验与版本化输出",
        "stage": "landed",
        "description": (
            "生成前校验引擎存在且启用、源素材归属项目；"
            "未显式传参时读取项目 rig_config；每次运行使用独立 run_id 输出目录与资产清单 URL，"
            "失败原因写入任务日志而不向客户端泄漏本机路径。"
        ),
        "open_source_tech": {
            "libs": ["SQLAlchemy Async", "FastAPI", "UUID run key"],
            "note": "backend/app/api/v1/generation.py；manifest_path 改为 /outputs/<pid>/<run_id>/manifest.json 相对 URL",
        },
        "optimization_notes": "仍需改为后台队列与任务历史表；补并发锁、配额、取消/重试与进度回调。",
        "changelog": [
            {
                "version": "v0.1.0",
                "summary": "生成任务消费源素材与 rig_config，校验引擎启停并隔离每次输出",
                "tech_notes": "GenerationRequest 增 source_asset_id/trajectory 与范围校验；EngineAdapter enabled 生效；run_id 目录防覆盖；Asset 记录对应独立 manifest",
            },
            {
                "version": "v0.1.1",
                "summary": "补源素材路径穿越防护，避免通用 Asset CRUD 注入任意本机路径",
                "tech_notes": "generation._source_path 对 upload_root.resolve() 做父目录校验；回归脚本新增 ../Windows/win.ini 注入用例",
            },
            {
                "version": "v0.1.2",
                "summary": "补齐采集棚半径/高度到适配器与 manifest，修复参数只存不用的断链",
                "tech_notes": "InferenceBackend.run 增 radius/height；Mock/FreeOrbit 占位生成使用半径与高度；manifest 增加 radius/height；修正 MockAdapter 局部变量遮蔽参数",
            },
            {
                "version": "v0.1.3",
                "summary": "生成接口改为 202 + 后台任务，避免真实 GPU 长任务被前端 30s 超时打断",
                "tech_notes": "run_generation 校验后立即返回 running Task；_execute_generation 使用独立 SessionLocal 执行；同项目运行中返回 409；启动时将遗留 running 标记为 interrupted",
            },
            {
                "version": "v0.1.4",
                "summary": "真实 GPU 任务进度回写任务表，管线看板可显示中间进度",
                "tech_notes": "InferenceBackend.run 增 progress_cb；RemoteGPUAdapter 将 Worker queued/running 进度映射到 0.1–0.85；_execute_generation 每阶段 commit task.progress/message",
            },
            {
                "version": "v0.1.5",
                "summary": "新增 GenerationRun 不可变运行历史，重复生成不再覆盖任务记录",
                "tech_notes": "新增 generation_runs 表（run_id/backend/status/progress/log/asset_id）；GET /api/v1/generation/runs；Pipeline 展示运行历史；启动恢复 running/queued 为 interrupted",
            },
            {
                "version": "v0.1.6",
                "summary": "项目删除级联清理资产、任务、运行历史与磁盘产物",
                "tech_notes": "ProjectService 覆写 delete；删除 assets/tasks/generation_runs/project 后清理 storage/uploads|outputs/<project_id>；verify_cpu_preview 增加级联删除断言",
            },
        ],
    },
    {
        "key": "gs-viewer-4dgs",
        "name": "本地 4DGS 渲染器（Visionary / WebGPU）",
        "stage": "landed",
        "description": (
            "独立 4dgs-viewer/：Visionary(Apache-2.0) WebGPU + ONNX Runtime Web，"
            "免训练、免独显，浏览器每帧 ONNX 推理生成 fp16 高斯基元并 GPU 端排序 + Splatting；"
            "时间轴 × 自由 6DoF 视角双轴可交互。内置程序化 4DGS ONNX 资产（24,000 基元）。"
        ),
        "open_source_tech": {
            "libs": [
                "Visionary-Laboratory/visionary",
                "onnxruntime-web@1.22.0",
                "three@0.171",
                "WebGPU",
                "onnx(python)",
            ],
            "note": (
                "4dgs-viewer/ 独立副本；Gaussian Generator 契约 time[1] -> "
                "gaussian_f16[N,10] + color_sh[N,48] + num_points[1]；"
                "tools/make_4dgs_onnx.py 免训练构图；Player.tsx 增加 4DGS 渲染器入口。"
            ),
        },
        "optimization_notes": (
            "✅ 接入 Player 渲染源抽象（v0.8.0，见 gs-render-source）；"
            "✅ 替换为真实 4DGS 转码资产（v0.7.0，见 real4dgs-transcoder）；"
            "剩余：按时间窗分片 + 按需预取与 LRU、空间化音频。"
        ),
        "changelog": [
            {
                "version": "v0.1.0",
                "summary": "Visionary WebGPU 引擎本地跑通 4DGS，时间轴/视角轴双轴实测通过",
                "tech_notes": (
                    "docs/4DGS渲染引擎与4DV.ai原理-v1.0.md 记录 4DV.ai=FreeTimeGS 链路与开源替代；"
                    "4dgs-viewer/ 建独立副本并精简 package.json 规避 vitest peer 冲突；"
                    "index.html 注入 GPUAdapter.requestDevice 缓存 shim 解决 ORT 'adapter is consumed'；"
                    "postinstall 复制 ORT wasm 到 src/ort/；web4d-boot.ts 绑定时间轴/播放/重置视角；"
                    "make_4dgs_onnx.py 用纯 onnx 构图生成 pos(t)=BASE+AMP_S*sin+AMP_C*cos 的 4DGS 资产"
                ),
            },
            {
                "version": "v0.1.1",
                "summary": "修复默认相机贴脸与高斯尺度过大导致的糊屏，中文 UI 与前端入口落地",
                "tech_notes": (
                    "尺度 s 0.014→0.0035、opacity 0.72→0.26~0.48、颜色时间振幅 0.12→0.02；"
                    "web4d-boot.ts 多次延迟 setCameraPosition([0,1.2,4.2]) 覆盖 App 异步 bbox 定位；"
                    "Player.tsx 增 4DGS 渲染器 ↗ 入口；本机 Iris Xe 核显实测 51–60 FPS"
                ),
            },
        ],
    },
    {
        "key": "4dv-local-mirror",
        "name": "4DV.ai 真实 4DGS 资产本地镜像",
        "stage": "landed",
        "description": (
            "把 4DV.ai 官方 viewer 前端与真实 4D 高斯资产完整镜像到本机："
            "rocket(34s/7 段) + wedding(8s/2 段)，PlayCanvas WebGPU + 5 个 WASM 解码器，"
            "浏览器零神经网络推理，时间由 per-splat motion/time 属性驱动。"
        ),
        "open_source_tech": {
            "libs": ["playcanvas", "webgpu", "wasm"],
            "note": (
                ".c.ply 压缩 PLY：element chunk 包围盒 + element vertex 6 个 uint32"
                "(packed_position/rotation/scale/color/motion/time)；"
                "temporalTree_bg.wasm 建 5s 时间窗索引、gsplatSorter_bg.wasm 深度排序；"
                "tools/relocalize.py 改写官方 JS 硬编码域名，serve.cjs 提供 Range/COOP/COEP"
            ),
        },
        "optimization_notes": (
            "P1 解析 packed_* 为自有渲染源（脱离官方前端）；"
            "仿 chunk 包围盒 + timeOption 为本项目 .4dv 契约加分段时间树；"
            "参照 sog4d 压缩降低资产体积（当前 84MB/34s）。"
        ),
        "changelog": [
            {
                "version": "v0.1.0",
                "summary": "官方 viewer 与 rocket/wedding 资产离线可跑，双轴交互实测通过",
                "tech_notes": (
                    "运行时网络取证得到 /api/v1/viewer?showdemo=4dv 12 项清单与 .c.ply 分段路径；"
                    "fetch_assets.py 镜像 77 文件/191MiB；serve.cjs SPA fallback 只对无扩展名路由生效"
                    "修掉 sw.js 的 MIME 报错；实测 updateTexture.motion/time 与 temporalTree.build"
                    " window=25 日志，拖拽后塔架/新人视角明显改变，videos=[] 排除 2D 预览"
                ),
            },
        ],
    },
    {
        "key": "gracia-local-mirror",
        "name": "Gracia 人物 4DGS 本地镜像",
        "stage": "landed",
        "description": (
            "把 Gracia PlayCanvas demo 的 SDK 与 Fashion 红裙人物 .mint 体积视频完整镜像到本机，"
            "复刻 /header + /chunks 流协议，实测外部请求数为 0、16 分片全本地、25s 时间轴可交互。"
        ),
        "open_source_tech": {
            "libs": ["playcanvas@2.17", "webgpu", "emscripten-wasm"],
            "note": (
                "GraciaPlayer hybrid(WebGL 上下文 + WebGPU) + GraciaSplats 在 postrender:layer 渲染；"
                ".mint = header(base64 25928B) + 16 chunks(各约 11MB)；"
                "官方 SDK 另有 openStatic()/local:// 支持整文件本地播放；"
                "setEnvLighting 用 12 个 SH 系数做高斯重光照"
            ),
        },
        "optimization_notes": (
            "SDK 私有容器不可解析，仅作播放器参考；"
            "可借鉴其按需预取 + 时间窗缓冲策略，用于自有分段 4DGS 资产；"
            "其余 4 个 demo(Singer/Juggler/Doctor/Cycling) 未镜像，按需扩展。"
        ),
        "changelog": [
            {
                "version": "v0.1.0",
                "summary": "SDK 与 16 分片全本地，离线断言 EXTERNAL=0 / 404=0",
                "tech_notes": (
                    "断点续传补齐 AIO SDK(2.75MB)；fetch_stream.py 下载 header+16 chunks+8.7MB 音频"
                    "(186MiB)；serve.cjs 的 /chunks 只返回本地真实存在分片，消除末尾预读越界 404；"
                    "demos.json 精简为 Fashion、favicon 返回 204；实测 0:14→0:20/0:25，拖拽后人物由正面变侧面"
                ),
            },
            {
                "version": "v0.2.0",
                "summary": "商店整包 mint 6 件上墙 + 页面 Stream in 2D 判据 + 本地地台显隐开关",
                "tech_notes": (
                    "从 projects?page=2 逐个点击进入取证：API 的 isDynamic/is2D/partType 三项全绿会假绿——"
                    "Raw Meets Raw / Juggler / In the Middle of the Party 实际只有视频预览，无 Stream in 2D/Play，"
                    "固化 R8 页面判据黑名单；按 KO 基准下载 The Swing / Aim High / Day-One Fans / Il Pizzaiolo，"
                    "mint-assets.json → catalog 自动 available → Wall 单一连续网格自动上墙，共 6 件可交互真 4DGS；"
                    "下载器修 detail 声明比 CDN 实际虚高 545,891B 导致末片永远 416 的真 bug（改读 Content-Range 真值）；"
                    "index.html 加本地地台显隐开关（◎/◌，用户显式选择优先于天空预设，不依赖 HDR 网络，断网可用），"
                    "顺带补 data-URI favicon 消除预存 404；验收 check_gracia_pedestal 静态 15/15 + "
                    "probe_pedestal_toggle 运行时 5/5 + probe_wall_pedestal_click 作品墙 iframe 6/6，全绿。"
                ),
            },
            {
                "version": "v0.2.1",
                "summary": "修复切 Sunset/Rosendal 天空后 4DGS 静默消失（SKYTYPE_INFINITE 层序遮挡）",
                "tech_notes": (
                    "用户报切日落后模型不见：HDR 正常、时间轴在走、console/网络全绿但高斯全无。"
                    "矩阵截图隔离出 DOME+projected 三预设正常 / INFINITE 两预设消失；"
                    "进一步只改 app.scene.sky.type=INFINITE→DOME 人物立刻出现，锁定根因为 "
                    "INFINITE 天空层盖住 postrender:World 的 splats（原版即有，此前用「无」未触发）。"
                    "两预设改 SKYTYPE_DOME + projected:true 并加红线注释；"
                    "验收 check_gracia_sky_type 20/20（注入 INFINITE 必红）+ "
                    "check_sky_sunset_pixels 5/5（红衣像素 1759→834）。"
                ),
            },
        ],
    },
    {
        "key": "real4dgs-transcoder",
        "name": "4DV 真实 4DGS 解码与跨引擎转码",
        "stage": "landed",
        "description": (
            "完整逆向 4DV .c.ply 的 6 个 packed uint32 位布局，用原厂 WASM 解码真值逐点校准，"
            "再把真实重建资产转码成 Visionary Gaussian Generator ONNX，接入项目自有 WebGPU 渲染器。"
        ),
        "open_source_tech": {
            "libs": ["onnx", "onnxruntime-web", "webgpu", "visionary"],
            "note": (
                "chunk 每 256 splat 一个 28-float AABB；unpack111011(11/10/11)、unpack8888、"
                "unpackRotation(2bit mode + 3x10bit smallest-three)；"
                "packed_time bits[11:21]=muT、bits[21:32]=log-σT；"
                "4D: pos=pos0+motion·dt, opacity=op0·exp(-0.5·dt²/σT²)"
            ),
        },
        "optimization_notes": (
            "自研解码器取代对原厂播放器的依赖；120k/1.26M 采样 + 主体 IQR 聚焦 + "
            "过滤超大尺度 splat + dt 钳制，实测 120000 点 59-60 FPS、零外部请求。"
            "原 P0（注册成 Player 渲染源）已于 v0.8.0 关闭，见 gs-render-source；"
            "剩余：按时间窗分片 + 按需预取，逼近原厂 96 万点画质。"
        ),
        "changelog": [
            {
                "version": "v0.1.0",
                "summary": "格式逆向 + 原厂 WASM 真值校准 10/10 全绿（含 2 条阴性对照）",
                "tech_notes": (
                    "probe-4dv-truth.cjs 用 Playwright route 注入 hook 到 blob worker，"
                    "抓到 dataPosition/Scale/Color/Rotation/Motion/Time 六个解码数组；"
                    "8 字段 median_rel_err <= 2.1e-4；"
                    "位段改成 11/11/10 → 误差 0.34175，muT 位移改回 12 → 0.51407，判据均变红"
                ),
            },
            {
                "version": "v0.1.1",
                "summary": "真实资产接入自有渲染器并出画面（观赏版 + 严格版）",
                "tech_notes": (
                    "四轮看图修复：SH DC 反算、过滤 cov>2.81 大 splat、IQR×4 主体聚焦、"
                    "Clip(dt,±0.2) 防飞散、N=120000 + opacity_gain 1.5；"
                    "ASSETS 三选一切换 + ?model= 参数；截图 verify/real4dgs-real4-t05.png；"
                    "probe-final-clean.cjs 修掉 4DV 未点 Interact 的假绿并扩到四个播放器"
                ),
            },
        ],
    },
    {
        "key": "gs-render-source",
        "name": "4DGS 渲染源接线与宿主桥接",
        "stage": "landed",
        "description": (
            "把 4DGS 从 Player 的外部链接升级为第 4 种 (view,time) 渲染源："
            "RENDER_SOURCES 注册表 + 主画布内嵌 iframe + postMessage 双轴驱动，"
            "宿主时间轴与视角轴统一控制真实 4DGS 画面，不再新开标签页。"
        ),
        "open_source_tech": {
            "libs": ["React", "postMessage", "Visionary", "onnxruntime-web", "WebGPU", "4DV.ai", "Gracia"],
            "note": (
                "4dgs-viewer ?embed=1 隐藏自身 UI 并禁用本地时钟；"
                "frame{t,view,playing} / resetView / ping → ready{asset,pointCount} / error；"
                "GS_LOOP=4 与 CYCLE_SECONDS=4 对齐；见 docs/4DGS渲染源接线与宿主桥接-v2.3；"
                "v0.1.1 起 4DV 火箭/婚礼 + Gracia 时装三个真实采集资产也注册为 kind:'embed' 渲染源，"
                "以 iframe 内嵌主画布（宿主不接管时间/视角轴，原厂播放器自带控件）；"
                "4dv-local/serve.cjs 在 autostart=1 时注入脚本自动点击 Interact 进入真 3DGS（绕过 2D 预览层）；"
                "v0.1.2 起婚礼/火箭真实高斯由自研引擎(:3001)本地原生渲染（?model=hq / ?model=rocket），"
                "不再依赖 iframe 借壳；Gracia 时装系 mint v6/rigel 神经体渲染，格式不兼容，仍为原厂 iframe"
            ),
        },
        "optimization_notes": (
            "剩余：按时间窗分片 + 按需预取逼近原厂 96 万点画质（可复用 frame 通道）；"
            "Gracia 时装若要本地真渲染需从其解码帧重新做 3DGS 重建（研究级+IP 风险，未排期）；"
            "P2（非本轮引入）：主前端 Google Fonts 未离线、:8000 后端指向另一项目导致 /api 404。"
        ),
        "changelog": [
            {
                "version": "v0.1.0",
                "summary": "P0 关闭：4DGS 注册成 Player 渲染源，主画布内嵌 WebGPU iframe",
                "tech_notes": (
                    "Player.tsx RENDER_SOURCES/GS_ENABLED/activeMode 注册表化，按钮由表生成；"
                    "gs 模式跳过 Three.js 贴图绘制并每帧 postToGs(frame)；"
                    "viewerReady 闸门修掉 ping 提前 ready 的假绿；"
                    "verify/probe-player-gs.cjs 9/9 全绿，阴性对照移除 gs 项后按钮消失、"
                    "iframe 不挂载、主画布回落程序化渲染（litRatio 0.9997），恢复后探针变红"
                ),
            },
            {
                "version": "v0.1.1",
                "summary": "三真实采集资产（4DV火箭/婚礼、Gracia时装）内嵌主画布，与自研引擎并存",
                "tech_notes": (
                    "RenderMode 扩到 7 种，RENDER_SOURCES 新增 dv-rocket/dv-wedding/gracia-fashion，"
                    "均 kind:'embed' + embedUrl 指向本地镜像 :3002/:3003；"
                    "isVendorEmbed 判定（kind==='embed' 且非 gs）：rAF 顶部 return 跳过宿主绘制、"
                    "双轴控件条件隐藏、主画布加 iframe 内嵌原厂播放器；"
                    "4dv serve.cjs autostart=1 注入 AUTO_SCRIPT 自动点 Interact 进真 3DGS；"
                    "verify/probe-player-vendor.cjs 四源按钮齐全+iframe挂载+外部请求0；"
                    "阴性对照移除 dv-rocket 后按钮与 iframe 同时消失，恢复后转红"
                ),
            },
            {
                "version": "v0.1.2",
                "summary": "本地真渲染突破：婚礼/火箭真实高斯由自研引擎(:3001)原生渲染，去 iframe 伪真实",
                "tech_notes": (
                    "病根在 verify/make_real4dgs_onnx.py 的降级参数（sigma_clamp=2.0/dt_clamp=0.2/"
                    "max_scale=0.05/低采样），非引擎；引擎契约 gaussian_f16[N,10]+color_sh[N,48] 无需改。"
                    "婚礼 HQ：real4dgs-wedding-hq.onnx 40万点 span11 dt不钳位 sigma0，onnxruntime 验证"
                    "可见点随t变化+位置单调漂移1.29+无NaN；"
                    "火箭 HQ：7段 .c.ply 系同一静态场景 LOD 切片（非时间帧，motion p50=0），"
                    "全7段聚合 800k点 span81 start-50 覆盖 muT -50~31s，逐点漂移8.07 连贯；"
                    "Player.tsx GS_MODELS 加 hq/rocket 并默认 hq；probe-gs-hq-rocket.cjs 验证"
                    "gs iframe src=:3001?model=hq / ?model=rocket（仅 :3001，不触达原厂端口）；"
                    "Gracia 时装 fileType=mint v6 renderer=rigel v4 神经体渲染非高斯，格式不兼容无法转 ONNX，"
                    "诚实保留原厂 iframe 并改名「Gracia 时装（原厂·非高斯）」；见文档 §9"
                ),
            },
            {
                "version": "v0.1.3",
                "summary": "火箭糊面/倒立/一秒钟三连修正：按原厂 settings.json 取景 + 时间轴按资产时长 + 自动环绕",
                "tech_notes": (
                    "用户实测反馈 ?model=rocket 画面一片蓝色糊面/像倒立/只走一秒，三处均非画质问题："
                    "①取景——归一化用了全场景 bbox 8858 单位，火箭塔(74单位)被压成 1/80（旧 pos_bbox ±5.3）；"
                    "新增 --norm-center/--norm-extent 直接对齐原厂 settings.json 相机"
                    "(rocket position[0,40,120] target[0,40,0] fov50 -> 视野高 112 单位，取 136 留边距)；"
                    "②时间轴——CYCLE_SECONDS 写死 4s，而原厂 animTracks.duration=34s(60fps)，8.5倍速体感'一秒钟'；"
                    "改由 ASSETS[key].duration 驱动，Player 侧 GS_MODEL_DURATION 同步；"
                    "③运动项——4DV motion 含极端离群点(max 2.22 归一化后)乘以 dt 84s 甩出 62 引擎单位；"
                    "7段 pos0 bbox 相同且 Y_p50 不随段序递增 -> rocket 是静态场景+相机环绕，故 --zero-motion，"
                    "时间维只由 sigmaT 门控表达（可见点 36.5万->19.6万，火箭本体在塔上->消失）；"
                    "④新增自动环绕（周期=资产时长，拖拽让位 3.5s）+ 面板「暂停/继续环绕」按钮，"
                    "内嵌模式不自动环绕（视角归宿主）；"
                    "⑤新增 verify/render_onnx_preview.py 离线投影自检（引擎同款相机，无 GPU 可验朝向/完整性/飞散）；"
                    "验收：新 ONNX pos_bbox ±1.000、34s 轴 |pos|max 恒 1.000、离线投影塔体竖直完整"
                ),
            },
            {
                "version": "v0.1.4",
                "summary": "Player 布局降噪：页签分组短名 + 工具条三组标签 + 模式显隐，纯视觉零逻辑改动",
                "tech_notes": (
                    "用户嫌 /player 页签乱。分析确认 Player 是宿主驱动(每帧 postToGs frame)、作品墙是 iframe 自治，"
                    "两者共用底层 iframe 但调用方式不同，Player 作为自研引擎协议调试台仍有用。"
                    "布局改动仅在 Player.tsx JSX 视觉层：TAB_SHORT 缩短长名(title 留完整说明)、"
                    "页签按 slice(0,3)/slice(3) 分内部调试源/真实采集源两组带竖线、"
                    "工具条拆素材源/引擎/播放三组带 groupLabel、引擎组仅 gs 模式出现且独立窗口归位、"
                    "播放组在 isVendorEmbed 隐藏(与底部控制条一致)；"
                    "素材源组必须常驻否则加载生成素材页签 disabled 依赖 selAsset 会断链。"
                    "未删页签(原厂 /viewer/<case> 入口仍在 Player，需先补 catalog 才能单独 PR 删)。"
                    "验收 check_player_layout.py 18/18(含 4 条阴性对照)、probe_player_layout.cjs 9/9、"
                    "截图 out/player-layout/*.png、全量回归全绿。"
                ),
            },
        ],
    },
    {
        "key": "mesh-asset-library",
        "name": "本地合规网格资产库",
        "stage": "landed",
        "description": (
            "15 个 Khronos 官方 GLB / 12 类 / SPDX 白名单（CC0-1.0、CC-BY-4.0）/ 15 张本机实拍海报，"
            "全部落盘且运行时零外链，用于断网部署下的网格模型调用、扩展解析与研发测试。"
            "独立 Vite 入口 /assets-lab.html（:3001），不进 4DGS 主渲染路径。"
        ),
        "open_source_tech": {
            "libs": ["Khronos glTF 2.0 / GLB", "three.js (MIT)", "Playwright", "SPDX License List"],
            "note": (
                "GLTFLoader + AnimationMixer + OrbitControls + THREE.WebGLRenderer；"
                "海报由 tools/snap_asset_posters.cjs 对本地 GLB 逐个实拍（480×360），"
                "MANIFEST.json 是资产/许可/海报的唯一真源，ATTRIBUTION.json 自动生成 CC-BY 署名"
            ),
        },
        "optimization_notes": (
            "three.js 升级需回归 15 个 GLB 加载 + 重拍 15 张海报；"
            "后续可补 KTX2 / Draco / Meshopt 压缩扩展样本；"
            "GLB 合流主画布需改 RenderLoop 做高斯 pass 与 mesh pass 分层并共享 device，属核心路径独立大 PR。"
        ),
        "changelog": [
            {
                "version": "v0.9.22",
                "summary": "网格列表接入 15 张本地实拍海报，预览可查当前模型，页签补引擎与标准说明",
                "tech_notes": (
                    "①海报：tools/snap_asset_posters.cjs 复用实验室渲染器逐个加载 GLB，"
                    "统一 480×360 机位截 canvas，纯像素判据（非背景像素≥1.5%、颜色数≥20）替代字节数判画面；"
                    "MANIFEST 增 poster 字段 + poster_policy，tools/attach_posters.py 离线幂等回填；"
                    "②界面：左侧纯文字列表改 2 列海报卡片网格，单资产分组第二格填「这一类测什么」说明，"
                    "右侧加当前模型徽标（名称/类别/许可/mesh/clip/引擎），默认加载 ToyCar 避免首屏空白；"
                    "③拍照：WebGLRenderer 开 preserveDrawingBuffer，「拍摄当前视角海报」输出 PNG；"
                    "④页签简化为「资产库 / 引擎与标准」，零外网徽标与 CC-BY 署名保留；"
                    "验收 check_assets_lab.py 8/8、probe_assets_lab.cjs 19/19，阴性对照：删 poster 字段/改回纯文字列表必须判红"
                ),
            },
        ],
    },
    {
        "key": "wall-visibility",
        "name": "作品墙展示总控台",
        "stage": "landed",
        "description": (
            "/real4dgs 资产库升级为作品墙展示总控台：统一 catalog 的每个可上墙资产带显示/隐藏开关，"
            "关闭后 /wall 网格不再渲染该模型；状态落盘 config/wall-visibility.json（可入库），"
            "默认全开，配置损坏也降级为全部显示，不让作品墙空白。"
            "v1.1.0 起把原「12 条 4DV 转码台账 + 29 卡显隐网格」两套上下布局合并为一个单行工具栏 + 双视图"
            "（卡片墙 / 技术清单），同一份 catalog 渲染，源数据/引擎资产/时长/球谐字段保留在技术清单并可查释义。"
        ),
        "open_source_tech": {
            "libs": ["FastAPI", "Pydantic v2", "React + TS", "Playwright"],
            "note": (
                "后端 GET/POST /api/v1/asset-visibility + catalog 每条输出 wall_enabled；"
                "原子写 tmp 名带 pid+uuid（避开 Windows WinError 32 / Linux 交错写）；"
                "前端仍以 asset_catalog 单一真源，Wall 过滤 wall_enabled!==false（缺省视为 true）。"
            ),
        },
        "optimization_notes": (
            "当前 29 个可上墙资产全部可切换；后续可加分组批量开关与按渲染器的展示策略；"
            "配置为全局单文件，并发由 threading.Lock 串行化，若将来多实例部署需迁到数据库。"
        ),
        "changelog": [
            {
                "version": "v1.0.0",
                "summary": "资产库加作品墙展示开关：关后网格不显示，状态持久化并支持一键全部恢复",
                "tech_notes": (
                    "①后端 asset_catalog 每条输出 wall_enabled，新增 GET/POST /asset-visibility；"
                    "写操作校验 id 在可上墙白名单（已隐藏项仍可恢复），threading.Lock + pid/uuid tmp 原子落盘；"
                    "②前端 Real4DGS 新增展示控制台（29 卡中文名/海报/单项开关/29-29 统计/全部显示），"
                    "Wall 过滤 x.wall_enabled!==false；"
                    "③验收 check_wall_visibility.py 20/20（N1-N5 阴性对照：去过滤/去字段/去白名单/固定 tmp/反转语义必红）、"
                    "probe_wall_visibility.cjs 8/8（关披萨师→墙 29→28 无该卡→恢复→29，自带兜底还原），"
                    "端到端 API 关闭/恢复实测，全量回归全绿。"
                ),
            },
            {
                "version": "v1.1.0",
                "summary": "资产库合并双布局：卡片墙 / 技术清单双视图 + 单行工具栏紧凑化",
                "tech_notes": (
                    "用户反馈上下两套布局浪费空间。①Real4DGS.tsx 一次并拉 catalog + visibility + real4dgs/cases，"
                    "按 dv-<slug> 把 12 条 4DV 转码台账对齐到 29 项统一目录，未转码案例补只读行，"
                    "下载/转码/官方/播放入口全部随行保留，播放链接仍带点数与 deg/SH 来源；"
                    "②显隐开关内嵌到每张卡/每一行，不再单独占一整块；卡片海报信息行合并点数/时长/球谐/源数据，"
                    "底部只留一行按钮，海报 16:10→16:9；③标题、统计、来源筛选、搜索、字段说明、视图切换、"
                    "全部显示合并到单行工具栏，页头说明压到一行；④技术字段释义做成可展开卡片，"
                    "回答「源数据/引擎资产/时长/球谐干嘛用」；"
                    "⑤验收 check_asset_library_layout.py 17/17（N1-N6 阴性对照：去双视图/去选中态/去字段说明/"
                    "去台账对齐/恢复两行页脚/拆回两行工具栏必红）、probe_asset_library_layout.cjs 9/9"
                    "（默认卡片墙→清单→筛选→搜索→切回，截图 out/asset-library-layout/）、"
                    "check_wall_visibility.py 20/20 与 probe_wall_visibility.cjs 8/8 仍全绿，"
                    "config/wall-visibility.json 终态 disabled=[] 无测试残留。"
                ),
            },
        ],
    },
    {
        "key": "engine-stack-standard",
        "name": "引擎选型与行业标准",
        "stage": "landed",
        "description": (
            "回答「咱们引擎到底用哪个」：主 4DGS 画布 = 自研 WebGPU 渲染器（Visionary / ONNX 契约，"
            "hq 婚礼 40 万点 / rocket 火箭 80 万点原生渲染）；iframe 借壳 :3002/:3003 是稳定兜底；"
            "网格资产实验室用 Three.js WebGL，仅测试 glTF 2.0 网格，不进主画布；"
            "宿主 :5180 代理固定指向 web4D 自有后端 :8001，绝不指同机 web3D 的 8000。"
        ),
        "open_source_tech": {
            "libs": [
                "W3C WebGPU / WGSL", "Visionary (Apache-2.0)", "ONNX Runtime",
                "Khronos glTF 2.0", "three.js (MIT)", "SPDX",
            ],
            "note": (
                "引擎结论与行业标准对照表同时写在 /assets-lab.html 的「引擎与标准」页签；"
                "网格侧 glTF 2.0 + KHR 扩展 + SPDX 是唯一有正式规范背书的一层；"
                "4DGS 侧尚无官方标准格式，采用 Visionary ONNX 契约作事实标准做自研适配，不可当成行业标准"
            ),
        },
        "optimization_notes": (
            "升级开源技术先动加载器/契约层、不动 RenderLoop 核心，每步跑 verify/ 全套判据与阴性对照，"
            "并保留 iframe 借壳兜底；许可红线：FreeTimeGS AGPL-3.0（传染）、4DGT CC BY-NC（禁商用）、"
            "4DV/Gracia 原厂闭源仅本机验证；可改可发仅 Visionary / Spark / 4DGaussians / three.js。"
        ),
        "changelog": [
            {
                "version": "v0.9.22",
                "summary": "引擎选型定稿 + 行业规范符合度对照 + 开源升级路径；修宿主前端空界面根因",
                "tech_notes": (
                    "①frontend/vite.config.ts 代理默认 8000→8001：:5180 手动启动时未带 VITE_PROXY_TARGET，"
                    "默认指到不存在的 8000 使 /api 全 500，总览/技术台账/管线看板整片空白；"
                    "实拍取证 7 个界面 pageerror 4~8 → 修复后全 0、台账 16 页签恢复；"
                    "阴性对照：改回 8000 必须 500/空白；同时消除误连同机 web3D 端口的风险；"
                    "②引擎与标准页签写清三条链路、8 项行业规范符合度、结论与许可红线表；"
                    "③本台账新增 mesh-asset-library / engine-stack-standard 两模块，"
                    "tools/seed_mesh_registry.py 幂等回填当前 db（不重启后端）"
                ),
            },
        ],
    },
]


async def seed_modules(db: AsyncSession) -> None:
    """按模块 key / 版本幂等回填台账，已有模块可继续追加新版本记录。"""
    for item in SEED_MODULES:
        mod = (
            await db.execute(select(Module).where(Module.key == item["key"]))
        ).scalar_one_or_none()
        if mod is None:
            payload = {k: v for k, v in item.items() if k != "changelog"}
            mod = Module(**payload)
            db.add(mod)
            await db.flush()  # 取 mod.id 供 changelog 外键

        for c in item["changelog"]:
            exists = (
                await db.execute(
                    select(ModuleChangelog.id).where(
                        ModuleChangelog.module_id == mod.id,
                        ModuleChangelog.version == c["version"],
                    )
                )
            ).scalar_one_or_none()
            if exists is None:
                db.add(ModuleChangelog(module_id=mod.id, **c))
    await db.commit()
