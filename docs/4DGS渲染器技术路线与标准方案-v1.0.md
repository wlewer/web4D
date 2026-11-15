# 4DGS 渲染器 · 技术路线与标准方案 v1.0

> 日期：2026-11-15　｜　状态：设计待评审
> 目标：Web 端 4D 高斯渲染器，达到「视频播放器」体验 —— 随意环绕、随意切屏、流畅拖时间轴。
> 本文回答四个问题：① 通用标准有没有　② 我们现在走的路对不对　③ 应该走哪条路　④ 怎么走成标准。

---

## 0. 结论摘要

| 问题 | 结论 |
|---|---|
| 3DGS 有通用标准吗 | **有，且已收敛**。`.ply`（事实标准）/ `.spz` v4（Niantic）/ `.sog`（PlayCanvas）/ `KHR_gaussian_splatting`（Khronos glTF 扩展，2026-02 RC，已 ratified） |
| 4DGS 有通用标准吗 | **没有**。业界明确表述 "None yet. Proprietary containers."，4DV / Gracia 各用私有容器，互不兼容 |
| 标准窗口期 | **刚打开**。MPEG 第 155 次会议（日内瓦）已决定征集动态 3DGS 测试素材（2026-10-15 截止），压缩技术提案征集在准备中；官方口径「静态场景先求互操作，动态场景列入长期研究」 |
| 我们现在的方向对不对 | **渲染性能维度上是错的**。不是在渲染 4D 高斯，是在「用 ONNX 解释器每帧重算一遍高斯」。数学对，执行引擎错 |
| 该走哪条路 | **路线 2：原生 4 维高斯 + GPU compute 求值**（FreeTimeGS 语义）。ONNX 降级为「外来模型入口」的慢通道 |
| 自研该投在哪 | **不是渲染器内核**（Visionary Apache-2.0 已够好），而是 **① 4D 资产中间表示（IR）　② 容器格式　③ 时间维度的 GPU 求值**。这三块是标准和护城河的落点 |

一句话：**3D 有标准可站，4D 是空地。我们已经拿着最原始的原生 4D 数据（4DV `.c.ply` 就是 FreeTimeGS 格式），却把它降级成了最慢的播放方式。**

---

## 1. 标准现状核查（事实 + 来源）

### 1.1 静止 3DGS：标准已收敛

| 格式 | 来源 | 压缩比（vs raw ply） | 采用情况 |
|---|---|---|---|
| `.ply`（raw） | INRIA 原始 | 1×（基准，约 240 B/splat） | 全生态事实标准，归档格式 |
| `.splat` | antimatter15 | ~1/7 | 早期 Web 轻量格式，丢 SH |
| `.spz` v4 | Niantic | ~1/10 | Spark / PlayCanvas Engine / SuperSplat / three.js r186 均支持 |
| `.sog` | PlayCanvas | ~1/15–1/20 | SuperSplat 运行时/交付格式 |
| `KHR_gaussian_splatting` | Khronos | 规范内未定 | glTF 扩展，**2026-02-03 发布 RC，现已 ratified** |

**要点**：3D 这一层我们不需要发明任何东西，直接站上去。`.spz` v4 是目前「开放规范 + 移动生态 + 最广采纳」的最优默认交付格式；`.ply` 用于归档。

### 1.2 运动 4DGS：没有标准，全是私有容器

| 项目 | 容器 | 可互操作 |
|---|---|---|
| 4DV.ai | 私有 `.c.ply` + `settings.json`（FreeTimeGS 变体） | ❌ |
| Gracia | `.mint` v6（`SANT\x01` 头，`renderer={type:"rigel",version:4}` 神经体渲染） | ❌ 且根本不是高斯，无法转 |
| 4D-GS（Wu et al. CVPR24） | 私有 ckpt | ❌ |
| FreeTimeGS（CVPR25） | 私有 | ❌ |

**MPEG 时间线**（关键窗口信号）：
- 155 次会议（日内瓦）：决定征集运动 3DGS 测试素材，截止 2026-10-15
- 压缩技术提案征集（Call for Proposals）：**在准备中**
- 官方口径：「当前聚焦静态场景互操作，动态场景作为更长期研究方向」

→ **含义：4DGS 编码标准的第一份提案还没开始收，我们现在做出的参考实现有机会成为被引用的 baseline。**

### 1.3 Web 端参考实现：空白

| 引擎 | 4D 支持 |
|---|---|
| Visionary（Apache-2.0） | ❌ 管线无时间维度（`preprocess.wgsl` 只有 `walltime`），靠外挂 ONNX 推理冒充 |
| Spark（MIT） | ❌ 仅 3D |
| SuperSplat / PlayCanvas SOG | ❌ 仅 3D，虽有三者中最好的压缩 |
| GaussianSplats3D | ❌ 仅 3D |

**结论**：**没有任何一个开源 Web 端引擎真正在 GPU 上做 4D 求值。** 这是真空，也是我们的位置。

---

## 2. 社区公认的四条技术路线，我们在哪

业界（Radiance Fields, 2026-08 综述）对 4DGS 的通行分类：

| # | 路线 | 代表 | 数据规模 | 能否流式 | 能否**瞬时 seek** | 备注 |
|---|---|---|---|---|---|---|
| 1 | 静态 splat + 变形场 | 4D-GS（Wu et al.） | 小 | 差（须全量下载） | 中（要过 MLP） | 物体出现/消失表达差 |
| 2 | **原生 4 维高斯** | Spacetime Gaussians / **FreeTimeGS（CVPR25）** | 中 | 好 | **极好（改一个 uniform）** | FreeTimeGS 实测 450fps@1080p / RTX4090；作者 Jiaming Sun 即 4DV.ai CEO |
| 3 | 逐帧 splat 序列 | Gracia（关键帧+运动增量）、4DV（连续追踪） | 大 | 好 | 好 | 像视频，能 seek/流式/剪辑 |
| 4 | 前馈 / 生成式 | 研究前沿 | — | — | — | 不需要逐场景优化，未成熟 |

### 2.1 我们的实际位置

**我们站在路线 1，且是其最慢的实现方式。**

| 环节 | 现状 | 问题 |
|---|---|---|
| 资产 | 4DV `.c.ply` —— **原生 4D 数据**（`pos0/motion/muT/sigmaT`），即路线 2 的原厂格式 | 拿到了最好的原料 |
| 烘焙 | `verify/make_real4dgs_onnx.py` 把 `pos(t)=pos0+motion·(t−muT)`、`w(t)=exp(−0.5(t−muT)²/σT²)` 编成**ONNX 算子图**（`Mul`/`Add`/`Exp`） | 数学没错 |
| 运行时 | `dynamic_point_cloud.ts:update()` → 每帧 `session.run(feeds, fetches)` | **每帧跑一次 ONNX 解释器** |
| 结果 | 4D 的时间维度 = 一个外挂的逐帧推理任务 | seek 要等推理、吞吐吃满、无法 LOD |

### 2.2 偏离的精确位置（可在代码里指认）

```
preprocess.wgsl          → 只有 walltime，无 motion / muT / sigmaT   ← 管线本身无时间维度
dynamic_point_cloud.ts   → update() 每帧调 onnxGenerator / session.run ← 时间维度外包给推理
make_real4dgs_onnx.py    → 用 Mul/Add/Exp 搭出 pos(t)、w(t)           ← 把 3 行公式编译成计算图
```

**本质**：`pos(t)` 是「3 次乘加 + 1 次 exp」。GPU compute shader 做 80 万点 < 0.5ms；交给 ONNX Runtime 则要先排算子、再全量读写 116 B/点的 buffer。

> 我们不是在渲染 4D 高斯，是在**用 ONNX 解释器模拟一个本该在 shader 里跑的三行公式**。

---

## 3. 目标定义：把「视频播放器体感」翻译成工程指标

| 用户语言 | 工程指标 | 当前（ONNX 每帧） | 目标（原生 compute） |
|---|---|---|---|
| 随意环绕 | 视角旋转帧率 | 60fps（受推理抢占） | **60fps 稳** |
| **随意切屏** | seek → 首帧延迟 | 一次完整推理 + 队列排队 | **≤ 1 帧（16.7ms）** |
| 流畅拖时间轴 | 时间轴帧率 | 受推理吞吐限 | **与拖视角同帧率** |
| 高画质 | 有效点数 / PSNR | 被迫降采样到 40–80 万点 | 同预算下 **2–4×** 点数 |
| 通用 | 支持来源数 | 1（4DV） | **≥ 4**（4DV / 3DGS / 4D-GS / 逐帧序列） |

### 3.1 吞吐对照（80 万点实测参数推算）

| 项 | 现状 | 目标 |
|---|---|---|
| 每点数据量 | 116 B（`gaussian_f16[10]` 20B + `color_sh[48]` 96B） | 126 B（+motion3/muT/sigmaT = 10B） |
| 稳态数据搬运 | **92.8 MB / 帧**（60fps → 5.57 GB/s 硬扛） | **0（一次上传 100.8 MB，之后只改 uniform）** |
| seek 成本 | 一次推理 | **1 个 float4 uniform** |
| LOD 能力 | 无（黑盒，无法按 `w(t)` 剔除） | 有（门控权重决定剔除，节省排序开销） |

---

## 4. 路线选择：路线 2 为主，路线 3 为辅，路线 1 退为入口

```
                     ┌─────────────────────────────────────┐
  4DV .c.ply ───────▶│                                     │
  3DGS .ply/spz/sog ▶│   Gaussian4D IR（中间表示）          │──▶ GPU compute 求值 ──▶ 60fps
  4D-GS 变形场 ─────▶│   统一：pos0/motion/muT/σT + 外观     │      （每帧 3 乘加 + 1 exp）
  逐帧序列 ─────────▶│                                     │
  Gracia .mint ──✗──▶└─────────────────────────────────────┘
       （神经体渲染，须先重渲成高斯）
  
  任意 ONNX 模型 ────▶ ONNX Runtime 慢通道（兼容入口，不追求性能）
```

**核心判断：不要把精力放在「让 ONNX 跑得更快」，那是给错误的架构做优化。** ONNX 只需保住「任何框架导出的模型都能播」这个兼容入口即可。

---

## 5. 核心设计：Gaussian4D IR

### 5.1 数据结构

```wgsl
// 一次上传，永不重传
struct Gaussian4D {
  pos0     : vec3<f16>,      // 基准位置（世界系，已归一化）
  cov6     : vec3<f16>[2],   // 协方差 6 自由度
  opacity  : f16,            // 基准不透明度
  sh       : vec3<f16>[16],  // SH 48 通道（RGB × 16 系数）
  // —— 时间维度（新增，10 字节）——
  motion   : vec3<f16>,      // 速度（单位/秒）
  muT      : f16,            // 活跃时刻中心
  sigmaT   : f16,            // 时间窗半宽
}

// 每帧求值（compute shader，逐点）
let dt = t - g.muT;
let pos = g.pos0 + g.motion * dt;
let w   = exp(-0.5 * dt * dt / (g.sigmaT * g.sigmaT));
let alpha = g.opacity * w;   // w < threshold → 直接剔除，不进排序
```

### 5.2 为什么这是「通用」的超集

| 来源 | 映射方式 | 损失 |
|---|---|---|
| **4DV `.c.ply`** | 字段一一直映（`pos0`/`motion`/`muT`/`sigmaT` 原厂同名） | **零** |
| 3DGS `.ply` / `.spz` / `.sog` | `motion=0, sigmaT=∞ → w≡1` | **零**（退化为静态） |
| 4D-GS（静态 + 变形场 MLP） | 采样 T 帧位置 → 拟合逐点 `motion`（分段线性/样条） | 小（强非线性运动有近似误差） |
| 逐帧 splat 序列 | `motion[i] = (pos[t+1] − pos[t]) / Δt` | 小（不连续性处需 σT 软过渡） |
| Gracia `.mint` | 无法直映（神经体渲染非高斯），需先渲成高斯序列 | 大但可行 |

**这套 IR 能覆盖当前所有主流 4DGS 来源，是「通用」的答案。** 而 4DV 那条是零损失 —— 因为我们拿的就是它的原生格式。

### 5.3 与 Visionary 的集成方式（改动范围可控）

关键发现：`preprocess.wgsl:42` 的 `gaussians_packed` 其实就是一个扁平 u32 数组：

```wgsl
pos_opacity: array<u32,2>,   // 8 B  = vec3<f16> pos + f16 opacity
cov:         array<u32,3>    // 12 B = 6 × f16
                             // 合计 20 B = gaussian_f16[N,10]
```

加时间属性只需把 `array<u32,2>` 改 `array<u32,3>`（+4B）另加一组 `array<u32,3>` 存 motion/muT/sigmaT（+12B），**或者**更干净的做法：新增一个独立 storage buffer `gaussian_motion`（stride 16B，GPU 对齐友好），在 `preprocess.wgsl` 的投影阶段读取。

| 方案 | 改动 | 风险 |
|---|---|---|
| A. 扩展现有 packed 结构 | `layouts.ts` stride 20→32；`preprocess.wgsl` struct 加字段 | 影响所有加载路径（PLY/SPZ/ONNX），需回归 |
| **B. 独立 motion buffer（推荐）** | 新增 binding + 新 storage buffer + 在 preprocess 里读 | 静态资产走原路径零影响，4D 资产多绑一个 buffer |

推荐 **B**：静态资产完全不受影响，4D 是「附加能力」，符合增量原则。

---

## 6. 分阶段实施

| 阶段 | 内容 | 交付判据（必须可验，含阴性对照） |
|---|---|---|
| **P0** 基线取证 | 实测现状：单帧 `session.run` 耗时、seek 延迟、排序耗时、有效点数 | 一张性能表；**改回 ONNX 路径后 seek 延迟必须实测变大**，否则基线无效 |
| **P1** 原生 4D compute | 新增 `gaussian_motion` buffer + preprocess 求值 + 时间 uniform；先接 4DV 火箭/婚礼 | ① 同机位离线渲染与 `render_onnx_preview.py` 逐像素近似（PSNR ≥ 35dB）② seek 延迟 ≤ 1 帧 ③ **把 motion 清零后画面必须变静止**（阴性对照） |
| **P2** 通用 IR 导入 | 3DGS `.spz`/`.sog` 静态直映；逐帧序列差分拟合 | 4 类来源各出一张播放截图；**3DGS 静态资产走新路径后必须与旧路径一致** |
| **P3** LOD + 门控剔除 | 按 `w(t)` 动态剔除不活跃高斯；时间分块流式加载 | 有效点数随 t 变化；**关掉门控后帧率必须掉**（证明它真在起作用） |
| **P4** 容器格式与标准化 | 定义 `.4dgs` 容器（基于 SPZ v4 扩展时间通道）；开源参考实现；对齐 Khronos / 提交 MPEG | 规范文档 + 参考解码器 + 一份跨引擎读通 demo |

---

## 7. 怎么走成「行业标准」——现实路径

**不能自称标准。标准是被采用出来的。** 可行路径只有一条：

1. **先做唯一能跑 60fps 的开源 Web 端 4D 参考实现**（Apache-2.0，与 Visionary 一致）。占位真空，才有资格谈规范。
2. **容器格式不发明，做扩展**：在 `.spz` v4 的头部加时间通道（`motion/muT/sigmaT` 可作为第 4 组 ZSTD 压缩的属性块），复用 Niantic 已建的生态与解码器。**这比发明新格式被采纳的概率高一个量级。**
3. **对齐 glTF 路线**：`KHR_gaussian_splatting` 已 ratified（3D）。4D 可以走 `KHR_gaussian_splatting_animation` 或 companion extension 的形式提给 Khronos —— 这条比 MPEG 快，因为 MPEG 官方明确说动态场景是「长期研究项」。
4. **同时向 MPEG 递交测试素材与参考实现**，卡在提案征集开放的时间点。

**不要做的事**：不要自己宣布一套「行业标准」然后就等别人支持。没有参考实现和跨引擎互通 demo 的规范没人会读。

---

## 8. 当前方向达标评估（直答）

| 维度 | 是否达标 | 判断 |
|---|---|---|
| 资产接入（自研 568 行） | ✅ **达标，是护城河** | 4DV 私有格式解通了，含 WASM 校准 R²=1.000000；这是别人最难复制的部分 |
| 渲染内核 | ✅ 选型正确 | Visionary Apache-2.0 是唯一合法且可用的 WebGPU 底座，不必自研 |
| **时间维度执行** | ❌ **达标不了，架构级缺陷** | 用 ONNX 每帧重算 `pos(t)`，seek 物理上做不到「随意切屏」 |
| 画质 | 🟡 被动降级 | 数学没错，但为跑得动被迫降到 40–80 万点；换原生 compute 后同预算可上 2–4× |
| 通用性 | ❌ 仅 1 种来源 | 只有 4DV；IR 未建立 |
| 标准化准备 | ❌ 未开始 | 无容器规范、无参考解码器、无合规声明 |

**核心结论：方向没偏在「做什么」，偏在「拿什么执行」。资产接入是对的、内核选型是对的，唯一致命的是把时间维度交给 ONNX 解释器。**

好消息：**数学已经写对了**（`make_real4dgs_onnx.py` 里的 `pos(t)` 和 `w(t)` 与 FreeTimeGS 定义完全一致），迁到 WGSL 是「搬运」不是「重写」。

---

## 9. 风险

| 风险 | 影响 | 应对 |
|---|---|---|
| FreeTimeGS 是 AGPL-3.0 | 拷代码进产品会强传染 | **只读论文与格式语义，不 vendor 代码**；我们在 `vendors/` 里只保留克隆供参阅，`4dgs-viewer/src` 保持零引用（当前已如此） |
| 4DGT 是 CC BY-NC 4.0 | 禁商用 | 同样只作参考，绝不引用 |
| Visionary 上游演进 | 我们的改动被覆盖 | 走独立 motion buffer（方案 B）+ 维护 `UPSTREAM.md` 记录上游 commit `76a2b93` 与逐文件改动 |
| 时间窗表达力 | `sigmaT` 门控无法表达强非线性形变（如人脸表情） | 明确边界：本方案目标是「体积视频」（位移+生灭），形变类需求走变形场或逐帧序列，不硬扛 |
| MPEG/Khronos 节奏慢 | 标准落地以年计 | 先做事实标准（开源 + 被采用），不等正式标准 |

---

## 10. 立即可做的三件事

1. **建合规底座**：`vendors/NOTICE`（逐仓库列许可证，标红 AGPL/NC）+ `4dgs-viewer/src/UPSTREAM.md`（记录上游 commit 与改动清单）。这是 Apache-2.0 的义务，也是将来升级/剥离的依据。
2. **P0 基线取证**：在带 GPU 的桌面 Chrome 上实测 `session.run` 耗时与 seek 延迟，把「架构错配」从判断变成数字。
3. **P1 原型**：拿火箭资产（motion 已清零，最干净）先跑通「独立 motion buffer + shader 求值」的最小闭环，用离线投影做像素级对齐验收。

---

## 附：术语与判定

- **瞬时 seek**：把时间从 `t1` 跳到 `t2`，画面在下一帧（≤16.7ms）即为 `t2` 的正确结果，无需等待任何异步任务。
- **阴性对照**：每条修复都必须写明「改回旧写法后哪个指标必须变差」，否则测试锁不住问题。
- **零损失直映**：`4DV .c.ply` → `Gaussian4D` 字段一一对应，不经过任何拟合或近似。

---

## 11. 实施进度（v1.1 · 2026-11-15）

### 11.1 已完成：P1 原生 4D GPU 求值

时间维度**已从 ONNX 推理迁到 compute shader**，静态资产走原路径不受影响。

| 改动 | 文件 | 性质 |
|---|---|---|
| `Time4D` struct + `eval_time4d()` + `read_motion_kinematics()` | `shaders/preprocess.wgsl` | 新增 |
| `gaussian_motion` storage（group1/binding5）、`uTime4D` uniform（group3/binding2） | 同上 | 新增 binding |
| `time4dUniforms`(16B) + `dummyMotionBuffer` + `packTime4D()` | `preprocess/gaussian_preprocessor.ts` | 附加 |
| `motionBufferGPU` + `setMotionBuffer / setTime4D / getTime4D` | `point_cloud/point_cloud.ts` | 附加 |
| `pc.getTime4D()` 透传 | `renderer/gaussian_renderer.ts` | 1 行 |
| `attachNative4D()` + 资产 `wedding4d` | `web4d-boot.ts` | 新增 |

**数据契约**（三处必须一致：Python pack / WGSL unpack / 校验脚本）

```
motion.bin 每点 3×u32 = 12 B
  word0 = pack2x16(motion.x, motion.y)
  word1 = pack2x16(motion.z, muT)
  word2 = pack2x16(sigmaT, 0)        // sigmaT<=0 表示恒活跃
```

烘焙侧新增 `--native4d`（ONNX 退化为静态基准容器，`time` 变为常量 initializer 以适配 `staticInference` 的空 feeds）与 `--motion-out`。

### 11.2 验收结果（CPU 复现 GPU 公式，`verify/check_native4d.py`）

400k 点婚礼资产，时长 11s：

| t(s) | 活跃点 | 占比 | 可见点 bbox_y | 可见点最大位移 |
|---|---|---|---|---|
| 0 | 75,925 | 19.0% | [-0.39, 0.52] | 0.69 |
| 2 | 89,196 | 22.3% | [-0.43, 0.39] | 0.36 |
| 4 | 88,436 | 22.1% | [-0.41, 0.45] | 0.22 |
| 6 | 67,924 | 17.0% | [-0.39, 0.38] | 0.31 |
| 8 | 65,374 | 16.3% | [-0.39, 0.38] | 0.65 |
| 11 | 63,399 | 15.8% | [-0.42, 0.38] | 1.15 |

- ✅ 门控在起作用：活跃点波动 28.9%（不是恒定值，说明 `w(t)` 真的在切点）
- ✅ 位移不发散：可见点最大 1.15（场景归一化半径 ≈1）
- ✅ 主体稳定：`bbox_y` 全程在 ±0.5 内，没有飞散

**阴性对照**（证明两项因素独立生效，不是巧合）：

| 对照组 | 活跃点 | 位移 |
|---|---|---|
| `sigmaT=0` | 恒 400,000（100%） | 恒 0 |
| `motion=0` | 与正向一致（75,925→63,399） | 恒 0 |

### 11.3 数据量对比（400k 点）

| 项 | 值 |
|---|---|
| ONNX（静态基准，含 initializer） | 169.4 MB |
| ONNX 运行时输出 `gaussian_f16[N,10]` + `color_sh[N,48]` | 46.4 MB |
| **motion.bin** | **4.58 MB**（12 B/点） |
| 每帧传输（推理路径） | 46.4 MB |
| **每帧传输（原生 4D）** | **16 B（一个 uniform）** |

### 11.4 待真 GPU 确认

沙箱无 WebGPU（`requestAdapter` 返回 null），以下只能由你本机验证：

1. `:3001/?model=wedding4d` 能否出画面（验证 WGSL 在 Tint 下编译通过 + 绑定无误）
2. 拖时间轴时是否**无卡顿**（seek 只改 uniform）
3. 与 `?model=hq`（ONNX 逐帧推理）对比流畅度与画质

自检顺序建议：先控制台看有无 `[web4D] 原生 4D 已挂载 400000 点`，再拖时间轴。

---

## 12. 实施进度（v1.2 · 2026-11-15）：P2 IR + P4 容器落地

### 12.1 本轮先回审了 P1（不允许跳过）

| 检查项 | 结论 | 证据 |
|---|---|---|
| WGSL 时间求值与 CPU 复现一致 | ✔ | `verify/check_native4d.py` 重跑：活跃点 75,925→63,399、位移 1.15，与 §11.2 同值 |
| 「P3 门控剔除」是否还没做 | **已实质完成** | `preprocess.wgsl:474` 在 `w < gate` 时 `return`，早于 `atomicAdd(&sort_infos.keys_size, 1)`（:625）→ 被剔除的点不占排序/绘制槽位，`sortStuff.num_points` 即有效点数 |
| 未做的是哪一半 | 只剩 **LOD 分级 + 时间分块流式**（`CHNK` 语义），属 P3 剩余项 | 见 §10 Q3 |

> 结论修正：上一版把「按 `w(t)` 剔除」列为 P3 待做，实际 shader 侧已靠「计数压实」实现。**先回审再动手**避免了一次重复劳动。

### 12.2 P4 容器格式：`.4dgs` v0.1

规范正文：`spec/4dgs-container-v0.1.md`
参考实现：`tools/4dgs/4dgs_ref.py`（Python）+ `4dgs-viewer/src/io/4dgs_container.ts`（TypeScript）

| 决策 | 内容 | 理由 |
|---|---|---|
| 不发明格式 | 静态属性语义与 `.spz` v4 一一对应，`SPZ4` section 可整块透传 | 新格式没人读；能被 3D 解码器降级读才有扩散可能 |
| 静态零损失 | `POS0/COV6/OPAC` 存 f32 原样 | 每个实现一套量化表 = 生态立刻分裂 |
| 时间通道 = GPU 精度 | `MOTN/MUT0/SGMT` 存 f16，可**字节级无损**重组 `motion.bin` | 容器与运行时缓冲同一精度，seek 只改 uniform |
| 单文件 + 分块压缩 | 32 B 头 + 32 B×n TOC + 64 B 对齐 section；每 section 独立 deflate（省 >5% 才压） | 一次 HTTP Range 取全量，也支持未来 `CHNK` 按时间片拉取 |

**体积（实测）**

| 资产 | `.4dgs` | ONNX 基线 | 倍数 |
|---|---:|---:|---:|
| 婚礼 400k / 11 s | **19.25 MB** | 177.60 MB | **9.2×** |
| 火箭 800k / 34 s | **33.46 MB** | 355.20 MB | **10.6×** |

### 12.3 验收（`verify/check_4dgs_container.py`，13 项全绿）

- A 可重现：同输入两次打包 sha256 相同
- B 保真：`POS0/COV6/OPAC` 与 ONNX initializer **逐位相同**；`SH0C` 最大误差 `4.88e-04`（f16 单 ulp 内）
- C 等价：容器 → `motion.bin` **逐字节相同**（4,800,000 B = 400k×12）
- D 降级：剥掉时间通道仍可读，静态属性不变
- E 阴性对照 7 项全部拒绝：CRC 篡改 / 截断 / `num_points+1` / 未知 fourcc / 未实现 codec / flags 单向 / 三元组残缺

**双实现对照**（`verify/check_4dgs_ts.mjs`）：Python 与 TypeScript 两份**独立写的**解码器读同一文件，文件 sha256、TOC 全字段、`motion_bin` sha256、`pos0/opac/sh` 字节 sha256 全等。
> 只有一份实现时，任何字节布局都能"跑通"——那只是那份代码的私有约定。**双实现对得上，字节布局才真的被规范确定。**

### 12.4 本轮新发现的陷阱（已写进规范 §6.3）

**从「降级基线 ONNX」反算时间通道会被钳制值污染。** `native4d-wedding.onnx` 的 `INV_SIGMA2` 有 **92.9%** 的取值精确落在 `[0.5, 50]` 两端（sigma clamp 的痕迹），反算出的 `σT ∈ [0.141, 1.414]`，而 `motion.bin` 里真实 `σT` 中位是 **0.045** —— 门控宽 3 倍以上，画面退化成「几乎静止的云」，且**不报错、不花屏**。

参考实现因此加了两道闸：落边界比例 >30% 时告警并要求改用 `--motion`；`--static-only` 显式产出 3D 降级容器。实测该判据对两个资产区分度清晰（婚礼告警 / 火箭静默，火箭 `INV_SIGMA2` 是 `7.9e-10…3.7e5` 连续分布）。

### 12.5 仍未完成

| 项 | 状态 | 卡点 |
|---|---|---|
| P3 剩余：LOD 分级 + `CHNK` 时间分块流式 | 规范已留 section，未实现取值逻辑 | 需真 GPU 测「关掉门控帧率必须掉」 |
| P4 剩余：`zstd` / 位置量化 / `SPZ4` 生成 / `CAMT` 样条细则 | 见规范 §10 Q1–Q5 | 量化方案要先定「公布量化表」这条硬约束 |
| 引擎直接读 `.4dgs`（绕过 ONNX） | TS 解码器已就绪，未接 `web4d-boot` | 需给 `PointCloud` 增设「外部属性缓冲」入口，属核心路径改动，须独立 PR + 真机回归 |
| 真机 GPU 验证（§11.4 三项） | 待用户桌面 | 沙箱无 WebGPU |
| Gitee push | 待用户更新凭据 | token 过期 403 |

---

## 13. 实施进度（v1.3 · 2026-11-15）：跨平台导入（P2 完成）

### 13.1 关键事实核查：FreeTimeGS 已公开自己的可移植格式

读 `vendors/FreeTimeGS/README.md`「FTGS PLY layout, version 1」一节与 `src/export_ftgs_ply.py`，确认它**明文定义**了 `.ftgs.ply` v1 与求值公式：

```
dt = t - time
position = [x,y,z] + [velocity_0..2] * dt
alpha    = max(sigmoid(opacity) * exp(-0.5*(dt/exp(log_duration))**2), 0.0001)
```

这与我们的 `pos0 + motion·(t−μt)` / `OPAC·exp(-0.5((t−μt)/σt)²)` **同构**，只差「归一化时间 ↔ 秒」一个标量。

> 这条事实改变了优先级：**不需要为「各平台兼容」发明中间层**——开源社区里血统最正的那一支（4DV.ai 的上游）已经给出了交换格式，站上去即可。这是「超集而非新造」原则的又一次兑现。

### 13.2 两条导入路径（已实现 + 已验收）

| 路径 | 覆盖平台 | 等级 | 实现 |
|---|---|---|---|
| `.ftgs.ply` v1 直映 | FreeTimeGS / 任何按该格式导出的模型 | **L0 零损失** | `tools/4dgs/ftgs_ply.py`（自研 binary PLY 读写 + 双向映射 + 可逆导出） |
| 逐帧 3DGS PLY 序列拟合 | 4DGaussians `time_XXXXX.ply` / 4DGT / Instant4D / 任意 3DGS 逐帧烘焙 | **L1 拟合** | `tools/4dgs/sequence_fit.py`（加权矩估计，无初值无迭代） |
| 私有 `.c.ply` | 4DV.ai | L0 | 已在 v0.7.0 完成（位段真值校准 10/10） |
| 神经体渲染 `.mint` | Gracia | **L2 明确不支持** | 不是高斯，拒绝假兼容 |

### 13.3 验收（`verify/check_platform_import.py`，全绿）

- **A 直映**：2 万点合成真值 → `.ftgs.ply` → 容器，`POS0/OPAC` 误差 `0`，`MOTN/MUT0/SGMT` `1.7e-4`（f16 级）
- **A′ 公式一致性**（比字段更强的判据）：容器公式 vs FreeTimeGS 文档公式，9 个时刻 × 2 万点，`max|Δpos|=1.5e-3`、`max|Δα|=4.5e-3`
- **A2 真实资产闭环**：婚礼 400k `.4dgs → .ftgs.ply → .4dgs`，`POS0/MOTN/MUT0/SGMT/SH0C` **逐位相同**，Σ `1.7e-7`，`motion.bin` 逐字节相同
- **C 序列拟合**：合成 16 帧，motion `0.02%`、μt `0.02%`、σt `1.1%`
- **D 阴性对照 4 条全红**：帧序打乱（σt `367.8%`）、时长单位误用（μt 偏 `1.495s`）、`time_units=seconds` 拒绝、opacity 二次 sigmoid（`Δ=0.237`）

### 13.4 两条实测得出的硬边界（都推翻了我原先的估计）

**① σt 可辨识需要 12 帧，不是 6 帧。**

| K | σt 误差中位 |
|---:|---:|
| 5 | 93.8% |
| 6 | 49.2% |
| 8 | 14.4% |
| **12** | **1.3%** |

`MIN_FRAMES_FOR_SIGMA` 由猜测的 6 改为实测的 12，低于直接拒绝并说明「二阶矩会退化成帧间隔的函数」。

**② 序列拟合的真正限制是采样密度，不是算法。** 真实婚礼（σT 中位 0.045 s / 时长 11 s）：

| K | 帧间隔 | 可见帧数中位 | σt 误差 | motion 误差 |
|---:|---:|---:|---:|---:|
| 16 | 0.688 s | 1 | 31.7% | 100% |
| 64 | 0.172 s | 2 | 17.9% | 0% |
| 256 | 0.043 s | 7 | **1.4%** | 0% |

即 **K ≳ 4 × duration / σt**。16 帧对 0.045 s 的时间窗相当于每 15 个窗才采一次——恢复出来的只是「某帧闪现」，不是原来的生灭节奏。**「逐帧导出再压成 4D」在窄时间窗资产上必然掉质量，原因是采样没包含信息，不是拟合算法不行。**

### 13.5 仍未完成

| 项 | 状态 |
|---|---|
| 跨引擎读通 demo（把 `.ftgs.ply` 喂 FreeTimeGS 自带 `player/`） | 格式已对齐，未跑（需构建其前端） |
| `SPZ4` 由静态前缀自动生成（Q8） | 未做，需接 SPZ 写入器 |
| import 时自动校验采样律（Q9） | 建议项，未实现 |
| 引擎直读 `.4dgs` / `.ftgs.ply` | 需给 `PointCloud` 加外部属性缓冲入口，核心路径，须独立 PR + 真机回归 |
| 真机 GPU 三项确认 / Gitee push | 待用户 |

---

## 14. 实施进度（v1.4 · 2026-11-15）：跨引擎读通（第三方解析器做判据）

### 14.1 先回审上一步：一条判据体系的结构性盲区

上一轮 P2 验收（`verify/check_platform_import.py`）全绿，其中 A2 判据是
「真实资产 `.4dgs → .ftgs.ply → .4dgs` 往返，五个字段逐位相同」。它看起来很硬，
但**两端都是我们自己的代码**。两端对同一个 header 字段若有相同误解，往返照样逐位相同。

把一端换成第三方后，立刻抓到 3 个真问题（其中 1 个是画面级的）。

> 方法论：**闭环只能证明自洽，不能证明正确。** 判据体系里必须至少有一条「另一端不是
> 我们写的代码」——这是 A–H 全部给不了的东西。

### 14.2 做法：直接 import FreeTimeGS 官方解析器

`vendors/FreeTimeGS/player/src/ftgs.js` 是纯 ES module（`parseHeader` + `readFTGS`），
只依赖 `Blob`/`DataView`，**不需要构建前端、不需要 GPU**，可以直接在 Node 里
`import`。它自带一整套硬断言（字段齐全、`ftgs_version=1`、`time_units=normalized`、
`sh_degree` 合法、所有属性必须 scalar float32、逐点 `Number.isFinite` 检查）。

于是判据变成：**官方解析器读我们导出的文件 → 与我们的容器解码逐点比**。

### 14.3 抓到的缺陷（本轮最值钱的产出）

**① `min_duration` 照抄 0.02 会把窄时间窗整体抬宽 4.85 倍（画面级）**

官方播放器做 `duration = max(header.min_duration, exp(log_duration))`。`min_duration`
是 FTGS **训练侧**常量（`MIN_DURATION = 0.02`，归一化时间），导出脚本会写进 header。
我们的资产恰好整体落在它之下：

| 资产 | 活跃点 `σt/D < 0.02` | `σt/D` 中位 | 抬宽倍数 | 官方读回后 `max\|Δα\|` |
|---|---:|---:|---:|---:|
| 婚礼 400k / 11 s | **79.6%** | `0.004125` | **4.85×** | **0.997** |
| 火箭 800k / 34 s | **48.3%** | — | — | **0.982** |

`α ∈ [0,1]`，`Δα=0.997` 等于「完全透明被判成完全不透明」——画面从「点状生灭」退化成
「整段常亮」。**不报错、不花屏、自身闭环全绿。**

修法：`min_duration` 的语义是「**该文件**允许的最短 duration」，写该资产真实归一化下限
即可（播放器只校验 `>0` 且 finite）。修复后 `被钳 0%`、`max|Δα| = 1.27e-5`（降 4.8 万倍）。

**② `σt = 0`（恒活跃）写成 `log(1e-8)` 会退化成「只在 μt 瞬间可见」**

容器契约用 `σt <= 0` 表示恒活跃，FTGS 没有这个概念。原实现 `log(max(σt/D, 1e-8))`
→ 读回 σ 为 1e-8 量级 → 门控只在 μt 附近有值，该点从「全程可见」变成「闪一下」。
修法：写哨兵 `1e6`（门控恒 1），导入端按阈值 `1e5` 还原为 `0`。
实测三类值（`σt=0` / 真实窄窗 / 烘焙哨兵 `6e4`）逐位往返全部还原。

**③ 三条判据口径错，造成假红（我自己的失误）**

| 判据 | 错误口径 | 现象 | 正确口径 |
|---|---|---|---|
| P5 协方差 | 逐元素相对误差取 max | `4.8e-2` 假红 | Frobenius 归一化：`2.8e-7`（逐元素差的那些是接近 0 的非对角项） |
| P8a 位置 | 逐点相对误差 | `4.5e-3` 假红 | 绝对差 / bbox 对角线：`6.85e-6 %` |
| P8b alpha | 相对误差 | `100%` 假红 | 绝对差（`α∈[0,1]`）：`1.27e-5` |

> 相对误差在**零点附近没有定义**。凡是量本身可以过零的量（位置、alpha、Σ 非对角项），
> 判据必须用「绝对差 / 该量的自然尺度」，否则一定会被极小值主导。

### 14.4 一个比自测更有分量的发现：TSOG v1 存在

FreeTimeGS 播放器目录下带 `docs/TSOG-SPEC.md`——**TSOG Version 1，Specification
release 1.0.0，2026-10-12**，由 OpsiClear-4DGS 独立维护（Apache-2.0），带
MUST/MUST NOT/SHOULD 条款。它规定「Xiaomi v4 Gaussian encoding 的受支持子集 +
播放默认值 + 一条内嵌音轨」。

其 §6.3 + §7 的时间模型与我们的容器**逐项同构**：

```text
opacity = baseAlpha * exp(-0.5*(dt/sigma)^2)   ↔  OPAC * exp(-0.5*((t-μt)/σt)^2)
pos     = position + velocity*(t - center)     ↔  POS0 + MOTN*(t - μt)
```

**一个独立团队、用完全不同的编码（ZIP + 无损 WebP + codebook 量化 + 16 位双图），
表达的是同一个数学结构。** 这是对容器时间模型最有力的外部佐证——比自己写十套单测
都强。

但它不推翻容器设计，而是**改变定位**：TSOG 的 `scales`/`sh0` 走 codebook（≤256 级）、
`means` 16 位、`quats` 8 位/分量，必然有损；本容器 f32/f16 原样。所以：

> **`.4dgs` 做母版（authoring / 验收基准），TSOG v1 做分发（体积小、有生态）。**
> 与 `.spz` 之于 glTF 的关系同理。详见规范 §7.5。

### 14.5 三个已知会踩的坑（已写进规范 §7.5）

1. **opacity 表示三种并存**：`OPAC` 线性 / `.ftgs.ply` logit / TSOG `A/255` 线性且
   **明文禁止 sigmoid**。每接一个格式都可能错一次（规范 Q13）。
2. **TSOG 的 quats 不是四个分量**：省略绝对值最大分量，A 通道 252..255 记录省略下标，
   缺失分量由 `sqrt(1-Σkept²)` 还原。
3. **TSOG 是 Y-up，导出时不能套 `FIX_TABLE`**：`diag(1,-1,1)` 是「渲染器看到的数据是
   倒的」的**显示补偿**，属显示约定，不是资产属性。混用会让导出物整体上下翻转。

### 14.6 仍未完成

| 项 | 状态 | 卡点 |
|---|---|---|
| TSOG v1 导出器（`.4dgs → .tsog`） | 条款已核对，未实现 | 核心是 codebook 聚类（≤256 级）+ quats 省略分量编码；需强制 VP8L |
| 引擎直读 `.4dgs` / `.ftgs.ply` | TS 解码器就绪，未接 `web4d-boot` | 需给 `PointCloud` 加「外部属性缓冲」入口，核心路径，须独立 PR + 真机回归 |
| P3 剩余：LOD + `CHNK` 时间分块流式 | 规范留 section，未实现 | 需真 GPU 测「关掉门控帧率必须掉」 |
| 真机 GPU 三项确认 / Gitee push | 待用户 | 沙箱无 WebGPU；token 过期 |

---

## 15. 实施进度（v1.5 · 2026-11-15）：TSOG v1 导出器（母版 → 分发）

### 15.1 为什么做这个：让「标准被采用」有一个可执行动作

§14.4 发现了 TSOG v1——一份带 MUST 条款、独立维护的 4D 高斯播放规范。**发现之后必须
接一个动作**，否则它只是"知道了"。动作有两个方向：

- 让别人读我们的格式（扩散成本全在别人身上，不现实）
- **我们把资产输出成别人已经在读的格式**（成本在我们身上，一次投入长期受益）

选后者。`.4dgs` 继续做母版（无损、可做逐位判据），`.tsog` 做分发（体积小、有生态）。

### 15.2 实现

`tools/4dgs/tsog_export.py`：ZIP(STORE) + `meta.json` + 9 张无损 WebP(VP8L)。

| 属性 | 编码 | 有损程度 |
|---|---|---|
| `means` | signed-log 域 → 16 位（`p = sign(n)(e^|n|−1)`） | 位置 `0.0008%` 场景对角线 |
| `scales` | log-scale → codebook（253 / 245 级） | 线性相对误差中位 `0.48%` / `0.52%` |
| `quats` | 省略绝对值最大分量 + 8 位×3 + A=252..255 | Σ 相对 Frobenius `6.2e-3` / `5.3e-3` |
| `sh0` | DC → codebook（250 / 256 级）；A = alpha×255 | 中位 `0.13%`（极值 max `1.38%`） |
| `timeline` | center/sigma → 16 位（R=center, G=sigma） | σ 中位 `0.34%` / `0.28%` |
| `temporal.means` | velocity → 16 位（3 通道） | 火箭全零 → 精确 |

体积：婚礼 400k **19.25 MB → 8.11 MB**（42%）；火箭 800k **11.35 MB**。

### 15.3 五个坑（全部有实测数字）

**① 省略分量必须非负（`Σ` 相对 Frobenius 0.66 → 6.2e-3）**
规范写 `The omitted component is nonnegative`，解码端用 `sqrt(max(0,1−Σkept²))` 还原——
**天然只给非负值**。编码端若只做 `w>=0` 规范化，凡是「绝对值最大分量恰好为负」的点都会
被翻成镜像旋转。**小样本测不出来**：对称协方差解出 `w=1`、`omitted=w`，恒为正。

**② codebook 必须覆盖值域（极值偏色 17.7% → 1.38%）**
Lloyd 迭代最小化均方误差，会把中心往密集区收缩、丢掉稀疏端点。实测 SH DC 的 codebook
只覆盖到 `±1.55`，真实值到 `±1.88`。修法：每次迭代后强制 `centers[0]=min`、`centers[-1]=max`。

**③ codebook 必须裁掉死中心**
分位初始化造出大量空簇，收敛后原地不动。实测 `scales` 只有 3 个唯一值时，256 项 codebook
里 **253 项没人用**，索引变成 `{0,85,171}` 这种稀疏集合——既白占 `meta.json`，又让
「索引越界」的阴性对照根本无法被触发（第一批 E2 就是这么假绿的）。

**④ σ 上限不能用分位截断（σ 相对误差 94.8% → 0.34%）**
`σ/D` 是**双峰**的（婚礼中位 `0.0041`、尾部到 `5454`）。99.9 分位把上限拉到 `1e4` 量级，
16 位线性量化的绝对精度变成 `0.18`，把 4.6 万个窄窗点直接压成 0。改用「4σ 等价全片可见」
的固定阈值（`exp(−0.5/16)=0.969`）。**分位截断在双峰分布上失效。**

**⑤ σ 上限必须随 center 实际范围自适应（火箭 dt_max=2.47）**
TSOG §6.3 明文允许 center 在 `[0,1]` 之外。火箭 800k 的 `μt` 到 **−50 s** → center = −1.47，
最远时刻 `dt` 达 2.47；写死 σ=4 时最差门控只有 `0.827`。改为
`gate_sigma = max(4, 3.3·dt_max)`（3.3 ≈ `1/sqrt(2ln(1/0.95))` 加余量）。

### 15.4 验收：两层判据，一层是别人的代码

`verify/check_tsog_export.py`：

- **容器层**：直接 `subprocess` 调官方 `tools/validate-tsog.mjs --require-profile`。
  它查 zip 校验和、meta 语义、派生时序、条目存在性、无损 WebP 头与尺寸。
  **这一层不是我们写的**。
- **数值层**：用 Pillow 解码 WebP，**严格按 TSOG-SPEC 的公式**还原
  位置/尺度/四元数/不透明度/时间中心/时间窗/速度，与容器原始 f32 比（T2–T10）。
  官方 CLI 明说 `Image pixels ... were not decoded`，所以这一层没人替我们做。

判据 T1–T10 + 阴性对照 E14–E18 全绿（两资产）。

> 分层的原因：**官方 CLI 只保证「文件是合法的 TSOG」，不保证「里面装的是对的资产」。**
> 前者可以借别人的代码，后者只能自己算——但自己算的公式必须是从规范文本直译的，
> 而不是从我们自己的容器实现里抄的。

### 15.5 仍未完成

| 项 | 状态 |
|---|---|
| `shN`（band 1–3：centroids + labels 两张图 + palette ≤65536） | **未实现**。当前对 `SH0C > 3 列`的资产**显式报错拒绝**，不静默丢高阶 SH |
| TSOG 全量属性校验（`decodeTSOG` + 浏览器 WebGL2） | 需真机浏览器；本仓库只能做容器层 + Python 数值层 |
| 引擎直读 `.4dgs` / `.ftgs.ply` | 需 `PointCloud` 外部属性缓冲入口，核心路径，须独立 PR + 真机回归 |
| P3 LOD + `CHNK` 时间分块流式 | 需真 GPU 测 |
| 真机 GPU 三项确认 / Gitee push | 待用户 |
