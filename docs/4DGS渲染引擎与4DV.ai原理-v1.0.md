# 4DV.ai 的 4D 高斯是怎么实现的 · 以及 web4D 本地渲染落地

> 结论先行：**4DV.ai 的模型与采集数据未开源，但它的渲染范式在开源社区是完整的**。
> 我们已在 web4D 项目里把开源渲染引擎 **Visionary** 本地跑通：WebGPU + ONNX Runtime，
> 免训练、免 NVIDIA 独显，浏览器里可同时拖拽「时间轴」与「视角轴」看到 4D 高斯。
> 入口：`4dgs-viewer/`，`npm run dev` → http://127.0.0.1:3001/

---

## 一、4DV.ai 到底怎么实现的

它的核心不是「普通 4DGS」，而是 **FreeTimeGS（CVPR 2025）**，出自 Jiaming Sun 团队（4DV.ai 创始人）的同一条研究线。

### 1. 全链路

| 阶段 | 做法 | 关键点 |
|---|---|---|
| 采集 | 多相机阵列（OBSBOT / NAB rig），逐帧精确相机标定，数据汇到数据中心 | 不是单目视频随便转；需要同步多视角 |
| 4D 重建 | 拟合 **4D Gaussian Splatting** 模型 | FreeTimeGS：高斯基元可在**任意时刻、任意位置出现** |
| 压缩 | 连续表示在时间上共享 splat 数据，而非每帧独立存一份 | 约 30–120 Mbps，家用宽带可流式传输 |
| 分发/渲染 | 4D 资产推流，浏览器实时渲染 | 浏览器侧用 PlayCanvas / WebGL；研究侧用 EasyVolcap + `zju3dv/fast-gaussian-rasterization` |
| 交互 | 任意视角 + 时间轴 + 空间化音频 | 「在一段视频的记忆里走动」 |

### 2. FreeTimeGS 与「普通 4DGS」的本质差别

普通 4DGS（如 4DGaussians, CVPR 2024）用 **canonical 空间 + 变形场**：
- 先建一套静态 3D 高斯，再用 HexPlane 4D 神经体素 + 轻量 MLP 解码出「每个时刻的位移/旋转/尺度/不透明度」；
- 遇到快速、复杂运动，变形场容易跟丢。

FreeTimeGS **不用变形场**：
- 每个高斯基元带一个 **motion function**（可在邻近区域移动）与 **temporal opacity function**（控制它在哪些时刻「活着」）；
- 训练用 4D 正则化损失 + 周期性基元重定位（periodic relocation）+ 渲染损失；
- 基元跨时间被**连续跟踪**，而不是逐帧独立重算 → 抑制闪烁，且大幅压缩。

论文报告：RTX 4090 上 1080p **450 FPS**；在 SelfCap 数据集上比 4DGS 高 2.4 dB、比 STGS 高 1.4 dB（动态区域 4.1 / 2.6 dB）。

### 3. 技术血统（可信度来源）

```
EasyVolcap (SIGGRAPH Asia 2023)      体积视频研究框架
   ↓
4K4D (CVPR 2024)                     4D 点云 + 硬件光栅化，RTX4090 1080p >400 FPS
   ↓
FreeTimeGS (CVPR 2025)               当前核心方法，任意时空高斯 + 运动/透明度函数
   ↓
InfiniteStudio (SIGGRAPH 2025 RTL)    实时采集→重建→分发全链路，80–200 Mbps
   ↓
4DV.ai                               商业化产品
```

### 4. 需要澄清的两点

- **「一段手机视频就能转 4D」是营销话术**。真实链路依赖多相机阵列 + 标定；单目方案（4DGT、Instant4D）仍在研究阶段，效果差距明显。
- 4DV.ai **没有开源权重、没有开源播放器、没有公开 4D 资产格式**。能复现的是「同类渲染范式」，不是「同一份模型」。

---

## 二、开源社区有什么（实测核验，2026-11-15）

| 类型 | 项目 | 能给我们什么 | 局限 / 许可 |
|---|---|---|---|
| **渲染引擎** | [Visionary](https://github.com/Visionary-Laboratory/visionary)（上海 AI Lab 等，534★） | **WebGPU + ONNX Runtime Web**，浏览器每帧推理生成高斯；支持 4DGS / Avatar / Scaffold-GS；three.js 插件；GPU 端 Radix 排序，论文报告比 SparkJS 快 84–135× | **Apache-2.0**；需 Chrome 113+、shader-f16；本次已本地跑通 |
| 渲染引擎 | [Spark](https://github.com/sparkjsdev/spark)（3887★） | Three.js 生态 3DGS 渲染，PLY/SPZ/SOG/KSplat | **MIT**；偏静态，动态需自己每帧喂 splat |
| 训练端 | [4DGaussians](https://github.com/hustvl/4DGaussians)（CVPR'24） | 逐场景优化 4DGS；官方 `onnx-export` 示例可把训练好的 `point_cloud.ply` 转 ONNX | Apache-2.0；训练需 CUDA，小时级 |
| 训练端 | [FreeTimeGS](https://github.com/OpsiClear-4DGS/FreeTimeGsVanilla) | 最接近 4DV.ai 的开源实现（gsplat 上的最小复现） | AGPL-3.0；训练需多视角视频 + GPU |
| 前馈重建 | [4DGT](https://github.com/facebookresearch/4DGT)（NeurIPS'25） | 加载预训练权重直接出高斯，免逐场景优化 | **CC BY-NC 4.0 禁商用**；≥16GB 显存；输入是 Aria 单目 `.vrs` |
| 前馈重建 | [Instant4D](https://github.com/Zhanpeng1202/Instant4D)（NeurIPS'25） | 单目视频分钟级 4DGS | 无 LICENSE；本机无 GPU 不可跑 |
| 官方示例资产 | Visionary README 的 `Neural Avatar + 4DGS` Google Drive | **现成 4DGS ONNX 模型**，下载即用、无需训练 | 国内网络直连不可达（本次实测 502），需代理/镜像 |

> 项目里 `vendors/SOURCES.md` 已对以上仓库做过 `git remote -v` + GitHub API 双证核验，含许可与「网传说法 vs 仓库实情」对照。

**结论**：社区不缺引擎、不缺训练代码、也确实有预训练资产；缺的是「国内可直连下载的真实 4DGS ONNX 资产」。这个缺口不影响把引擎跑起来。

---

## 三、web4D 能不能跑？—— 能，已落地

### 三条路线对比

| 路线 | 需训练 | 本机核显可跑 | 真 6DoF | 现状 |
|---|---|---|---|---|
| A · `.4dv` 视频矩阵（现有 Player） | 否 | ✓ | 有限（视角轴插值） | 已落地 |
| **B · Visionary + 4DGS ONNX（本次新增）** | **否** | **✓ 已实测** | **✓** | **已落地** |
| C · 4DGS 训练（路线 B 二期） | 是 | ✗ 需 CloudGPU | ✓ | 待办 |

### 落地内容

| 项 | 位置 |
|---|---|
| 独立渲染器（中文 UI，时间轴 + 播放 + 自由视角 + 资产信息） | `4dgs-viewer/` |
| Visionary 渲染核心副本（Apache-2.0） | `4dgs-viewer/src/`（除 `web4d-boot.ts`） |
| 4DGS ONNX 资产（免训练，24,000 基元，10.25 MB） | `4dgs-viewer/public/models/web4d-4dgs.onnx` |
| 资产生成器（纯 `onnx` Python 包，无需 PyTorch/GPU） | `4dgs-viewer/tools/make_4dgs_onnx.py` |
| 运行说明与踩坑清单 | `4dgs-viewer/README.md` |
| 浏览器实测截图 | `verify/4dgs-cam-*.png`、`verify/viewer-v1-*.png` |

### 渲染契约（Visionary 的 Gaussian Generator）

```
输入  time                     float32[1]     归一化 0..1
输出  gaussian_f16  [N,10]      float16        [px,py,pz,opacity, m00,m01,m02,m11,m12,m22]
      color_sh      [N,48]      float16        SH 系数，rgb = 0.5 + 0.28209 × DC
      num_points     [1]         int32
```

浏览器每帧：把 `time` 喂给 ONNX Runtime **WebGPU EP** → 输出直接写进 `GPUBuffer`（不回读 CPU）→ WebGPU 端并行排序 → Splatting 光栅化。

**关键设计**：视角由相机矩阵决定，时间由 ONNX 推理决定，两者解耦 → 用户可任意组合 `(view, time)`。这与本项目 CODEBUDDY.md 的「渲染源抽象」约定一致，是继 `.4dv` 视频矩阵之后的第二种渲染源。

### 内置资产怎么来的（诚实说明）

`pos(t) = BASE + AMP_S·sin(2πt) + AMP_C·cos(2πt)`，每个基元走一条闭合椭圆轨道，用 `onnx` 直接构图，只含 `Mul/Sin/Cos/Add/Concat/Cast`。

这是**为验证引擎而构造的程序化 4DGS 资产**，能证明「引擎本地跑通 4D 高斯、双轴可交互」，但**不是从视频重建的真实场景**，画质不等同 4DV.ai。换成真实资产只需替换 `.onnx` 文件：

```bash
# 方式 1：拿到官方 4DGS ONNX 示例（需代理）→ 放进 public/models/，改 MODEL_URL
# 方式 2：4DGaussians 训练好的 point_cloud.ply → ONNX（导出需 PyTorch+CUDA，推理只需浏览器）
python onnx_template.py --ply path/to/point_cloud.ply --out gaussians4d.onnx
```

---

## 四、本机实测记录

| 项 | 结果 |
|---|---|
| 环境 | Windows 11 / Chrome 157 / Intel Iris Xe (gen-12lp, D3D12) |
| WebGPU | `navigator.gpu` ✓，`shader-f16` ✓，最小 compute 冒烟测试通过 |
| 模型 | 24,000 基元，fp16 高斯 + 48 通道 SH |
| 帧率 | 约 51–60 FPS（核显，无独显） |
| 时间轴 | t=0 / 0.25 / 0.5 截图结构明显旋转、层间错动 |
| 视角轴 | 拖拽后得到完全不同的投影（真 3D 结构，不是 2D 贴图） |
| 手动定格 | 拖滑杆到 0.500 → 自动暂停，画面定格在该时刻 |

### 踩坑清单（已解决，避免重复）

| 坑 | 现象 | 解法 |
|---|---|---|
| ORT 与 App 各建 GPUDevice | `adapter is "consumed"` | `index.html` 注入 `GPUAdapter.prototype.requestDevice` 缓存 shim，共享同一 device，零改 vendor 源码 |
| ORT wasm 404 | session 创建失败 | `postinstall` 复制 wasm 到 `src/ort/`；页面放 Vite 根目录 |
| 模型 URL `/models/...` | Git Bash 把参数转成 `C:/.../PortableGit/...` 本地路径 | 传完整 `http://` URL 或 `MSYS2_ARG_CONV_EXCL='*'` |
| 高斯尺度/opacity 过大 | 全屏糊成色块 | `s≈0.0035`、opacity 0.26–0.48 |
| 默认相机贴脸 | 结构占满屏幕 | `setCameraPosition([0,1.2,4.2])`，并延迟多次覆盖 App 的异步 bbox 定位 |
| 原仓库 `npm install` 崩溃 | `edgesOut` null（vitest 4 与 browser-playwright 5 peer 冲突） | 独立副本精简 `package.json`，移除 vitest 相关 devDeps |

---

## 五、还差什么 / 下一步

| 优先级 | 事项 | 说明 |
|---|---|---|
| P0 | 拿到**真实** 4DGS ONNX 资产 | 官方 Google Drive 示例（需代理）或 4DGaussians 导出；格式已验证兼容，替换文件即可 |
| P1 | 接入前端 Player 的渲染源抽象 | 把 4DGS 作为第三种 `(view,time)` 渲染源注册，UI 不变；目前是独立入口 |
| P1 | 资产按需流式加载 | 10 MB 模型目前整包加载；大模型需分块 / LRU |
| P2 | 真实 GPU 训练（路线 C） | CloudGPU 跑 FreeTimeGS / 4DAnyone，产出可商用 4DGS 资产 |
| P2 | 空间化音频 | 4DV.ai 的差异化体验，与 4DGS 渲染正交 |

---

## 六、参考

- FreeTimeGS (CVPR 2025) / 4K4D (CVPR 2024) / EasyVolcap (SIGGRAPH Asia 2023)
- Visionary: https://github.com/Visionary-Laboratory/visionary · https://arxiv.org/abs/2512.08478 · https://visionary.openxlab.org.cn/
- 4DGaussians: https://github.com/hustvl/4DGaussians
- 4DV.ai 技术拆解：https://ruoqijin.com/blog/how-4dv-ai-works
- 本地台账：`vendors/SOURCES.md`、`4dgs-viewer/README.md`
