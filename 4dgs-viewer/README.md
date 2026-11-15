# web4D · 本地 4D 高斯渲染器

基于开源 [Visionary](https://github.com/Visionary-Laboratory/visionary)（上海 AI Lab 等，Apache-2.0）的 **WebGPU + ONNX Runtime** 高斯泼溅引擎，在浏览器里实时渲染 4D Gaussian Splatting 资产。

**不需要训练、不需要 NVIDIA 独显、不需要云端 GPU**。本机 Intel Iris Xe 核显已实测通过。

## 快速启动

```bash
cd D:/HBuilderProjects/web4D/4dgs-viewer
npm install          # 首次约 1 分钟；postinstall 会把 ORT wasm 复制到 src/ort/
npm run dev           # http://127.0.0.1:3001/
```

浏览器要求：Chrome / Edge 113+，WebGPU 与 `shader-f16` 可用（`chrome://gpu` 查看）。

> 生产构建（可选）：本机 Windows 临时目录有权限限制，`vite build` 需把 TMP 指向项目内目录：
> `mkdir -p .tmp && TMP='D:\HBuilderProjects\web4D\4dgs-viewer\.tmp' TEMP='D:\HBuilderProjects\web4D\4dgs-viewer\.tmp' npx vite build`。
> 日常使用只需 `npm run dev`，已实测通过。

打开页面后：
- **时间轴滑杆 / 播放** → 第 4 维，ONNX 每帧推理生成新的高斯基元
- **左键拖拽 / 右键拖拽 / 滚轮** → 自由 6DoF 视角
- **重置视角** → 回到默认机位
- **资产信息 → 下拉切换** 三套资产（切换会刷新页面，避免 App 内部状态残留）

| `?model=` | 资产 | 说明 |
|---|---|---|
| 空 / `proc` | `web4d-4dgs.onnx` | 程序化合成，24k 点，验证引擎用 |
| `real` | `real4dgs-wedding.onnx` | **4DV 真实婚礼人物 4DGS**，120k 点（观赏版） |
| `strict` | `real4dgs-wedding-strict.onnx` | 同上，保留原厂严格 σT² 时间窗（对照） |

## 内嵌宿主模式（`?embed=1`，v0.8.0）

项目主播放器 `frontend/src/pages/Player.tsx` 已把本渲染器注册为第 4 种 `(view,time)`
渲染源，通过 iframe 加载 `http://127.0.0.1:3001/?model=real&embed=1`，**不再新开标签页**。

嵌入态行为：
- 隐藏 top-bar / 侧边面板 / 面板开关，只留画布与加载、错误反馈（`index.html` 的 `body.embed`）。
- 禁用本地时间循环，**时间由宿主每帧下发**，避免双时钟互相打架。
- 独立窗口模式（不带 `embed`）行为完全不变，仍是自带时间轴 + 播放按钮。

协议（命名空间 `__web4d`，入站校验 `e.source === window.parent`）：

| 方向 | 消息 | 载荷 |
|---|---|---|
| 宿主 → 本渲染器 | `frame` | `{ t, view, playing }` — 归一化时间 / 归一化环视角 / 播放态 |
| 宿主 → 本渲染器 | `resetView` / `ping` | — |
| 本渲染器 → 宿主 | `ready` | `{ asset, pointCount }`，**仅在 ONNX 加载完成后** |
| 本渲染器 → 宿主 | `error` | `{ message }` |

`view` 绕世界 Y 轴重定位相机，保留用户俯仰角与缩放半径；宿主视角不变时不接管，
把控制权留给 iframe 内原生 6DoF 拖拽。完整规范与验收见
`docs/4DGS渲染源接线与宿主桥接-v2.1.md`。

## 真实重建资产（v2.0，2026-11-15）

`real` / `strict` 两个资产不是合成的，而是把 4DV.ai 公开 demo 的
`wedding/100w+sh0_v2/00.c.ply`（1,262,934 个高斯基元，30 MB）**解码后转码**而来：

```
4DV .c.ply → decode_4dv_ply.py → .npz → make_real4dgs_onnx.py → 本引擎 ONNX
```

格式已用**原厂 WASM 解码真值逐点校准**（8 字段 median_rel_err ≤ 2.1e-4，
另有 2 条阴性对照，`verify/verify_decode_truth.py` 输出 `10/10 ALL GREEN`）。
完整位布局、4D 时间语义、四轮画质修复过程见
`../docs/4DGS真实资产转码与能力矩阵-v2.0.md`。

本机实测：`120,000` 点 / **59–60 FPS** / 时间轴 0→8 s 有渐入渐出 / 拖拽真 3D 视角 /
零外部请求 / 零 console error。截图：`../verify/real4dgs-real4-t05.png`。

> **边界**：原厂用 96 万有效点 + 完整 SH + 分段 temporalTree；本转码是 120k 采样 +
> SH0 + 单分片，画质不等同 4DV.ai。观赏版做了 3 处工程适配（σ² 下界钳制 2.0、
> 位移 dt 钳制 ±0.2 s、opacity 增益 1.5），严格版保留原厂参数供对照。
> 资产版权归 4DV.ai，**仅本机技术验证**，不得商用/再分发/提交公开仓库。

## 本机实测（2026-11-15）

| 项 | 结果 |
|---|---|
| GPU | Intel Iris Xe (gen-12lp, D3D12)，`shader-f16` 支持 |
| 浏览器 | Chrome 157 |
| 模型 | `web4d-4dgs.onnx`，10.25 MB，24,000 个时空高斯基元 |
| 推理 | ORT WebGPU EP，每帧输出 `gaussian_f16[24000,10]` + `color_sh[24000,48]` + `num_points` |
| 渲染 | WebGPU GPU 端 Radix 排序 + Splatting，FPS 约 55–60 |
| 交互 | t=0 / 0.25 / 0.5 结构明显旋转；拖拽视角得到不同投影 |

截图证据：`../verify/4dgs-cam-t0.png` / `4dgs-cam-t025.png` / `4dgs-cam-orbit.png`。

## 4DGS 资产的契约（Gaussian Generator）

Visionary 把「4D 高斯模型」抽象成一个 **ONNX 生成器**：

| 方向 | 名称 | 类型 / 形状 |
|---|---|---|
| 输入 | `time` | float32 `[1]`，归一化 0..1 |
| 输出 | `gaussian_f16` | float16 `[N,10]`：`[px,py,pz,opacity, m00,m01,m02,m11,m12,m22]` |
| 输出 | `color_sh` | float16 `[N,48]`：SH 系数，前 3 项为 DC（`rgb = 0.5 + 0.28209 * DC`） |
| 输出 | `num_points` | int32 `[1]` |

浏览器每帧把 `time` 喂给 ONNX Runtime WebGPU EP，输出直接写进 GPUBuffer，渲染器不再回读 CPU，直接排序 + 光栅化。**这就是「时间维 + 视角维」双轴解耦的关键**：视角由相机矩阵决定，时间由模型推理决定。

## 内置资产是怎么来的（免训练）

`tools/make_4dgs_onnx.py` 用 `onnx` Python 包直接构图，无需 PyTorch / GPU / 训练数据：

```
pos(t) = BASE + AMP_S * sin(2πt) + AMP_C * cos(2πt)
```

每个高斯基元沿一条**闭合椭圆轨道**运动，是一个显式的时空（4D）高斯表示。彩虹色由 `theta` 决定，协方差为各向同性。生成的 ONNX 图只用了 `Mul / Sin / Cos / Add / Concat / Cast`，ORT WebGPU EP 全部支持。

```bash
npm run asset    # 或
python tools/make_4dgs_onnx.py --out public/models/web4d-4dgs.onnx --n 24000 --variant trig
```

> **诚实说明**：这是为验证渲染引擎而构造的**程序化 4DGS 资产**，不是从真实视频重建的人物/场景模型。它能证明「引擎本地跑通 4D 高斯、时间轴 + 视角轴都可交互」，但不等于 4DV.ai 那种影视级重建质量。

## 换成真实的 4DGS 预训练模型

| 路径 | 说明 |
|---|---|
| Visionary 官方示例资产 | README 中 `Neural Avatar + 4DGS` 的 Google Drive 目录；国内网络不可达时可用代理或镜像下载，把 `.onnx` 放进 `public/models/`，改 `src/web4d-boot.ts` 的 `MODEL_URL` 即可 |
| 4DGaussians → ONNX | 用官方 `onnx-export/ONNXExample-4dgs/onnx_template.py`：`python onnx_template.py --ply <训练好的 point_cloud.ply> --out gaussians4d.onnx`。需要 PyTorch + CUDA 环境导出，但**推理只需浏览器** |
| 其它算法 | Visionary 的 Gaussian Generator 契约支持 Scaffold-GS / Neural Avatar / 自定义 MLP，导出 ONNX 后即可插拔 |

## 关键技术坑（已解决，勿重复踩）

| 坑 | 现象 | 解法 |
|---|---|---|
| ORT 与 App 各建一个 GPUDevice | `adapter is "consumed"` | `index.html` 头部注入 `GPUAdapter.prototype.requestDevice` 缓存 shim，让两边共享同一 device（无需 patch vendor 源码） |
| ORT wasm 路径 | 404 / session 创建失败 | `npm postinstall` 把 ORT wasm 复制到 `src/ort/`；页面放在 Vite 根目录，使 `getDefaultOrtWasmPaths()` 命中 `/src/ort/` |
| 模型 URL 以 `/` 开头 | Git Bash 把参数转成 `C:/.../PortableGit/...` 本地路径 | 传完整 `http://` URL，或设 `MSYS2_ARG_CONV_EXCL='*'` |
| 高斯尺度 / opacity 过大 | 全屏糊成一片色块 | 尺度 `s≈0.0035`、opacity `0.26–0.48`；相机 `[0,1.2,4.2]` |
| npm 装依赖失败 | `Cannot read properties of null (reading 'edgesOut')` | 原仓库 `vitest@4` 与 `@vitest/browser-playwright@5` peer 冲突；本副本精简 `package.json`，移除 vitest 相关 devDeps |

## 目录

```
4dgs-viewer/
├── index.html                 # 中文播放器 UI + device 共享 shim
├── src/
│   ├── main.ts                # Visionary App 入口（原样）
│   ├── web4d-boot.ts          # web4D 启动/时间轴/视角绑定
│   ├── app/ · renderer/ · shaders/ · ONNX/ ...   # Visionary 渲染核心（原样）
│   └── ort/                   # npm postinstall 生成的 ORT wasm
├── public/models/
│   ├── web4d-4dgs.onnx                    # 程序化合成（自有）
│   ├── real4dgs-wedding.onnx              # 4DV 真实资产转码（第三方，仅本机）
│   └── real4dgs-wedding-strict.onnx       # 同上，严格时间窗
├── tools/make_4dgs_onnx.py    # 免训练 4DGS ONNX 生成器
├── scripts/fix_onnx.mjs
└── package.json / vite.config.ts

解码/转码工具位于仓库 `verify/`：
`decode_4dv_ply.py` · `probe-4dv-truth.cjs` · `verify_decode_truth.py` ·
`make_real4dgs_onnx.py` · `probe-real4dgs.cjs`。
```

## 许可

渲染核心来自 Visionary-Laboratory/visionary，**Apache-2.0**。
`web4d-4dgs.onnx` 由本项目自行生成，无第三方数据。
`real4dgs-wedding*.onnx` 源自 4DV.ai 公开 demo 资产，**版权归原厂，仅本机技术验证**，
已由仓库 `.gitignore` 与 `4dv-local/.gitignore` 双重排除，不得提交公开仓库或商用。
