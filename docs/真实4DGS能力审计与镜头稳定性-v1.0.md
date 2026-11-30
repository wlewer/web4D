# 真实 4DGS 能力审计与镜头稳定性（v1.1 · 2026-11-16）

> v1.1 变更：① 修正 v1.0「火箭不是真 4D」的绝对化表述——4DV 技术是真 4DGS，火箭是"真格式存相机主导场景"，见 §1；② 新增资产类型标识（4DGS / 静态 3DGS / 网格动画·非高斯），见 §10。

> 回应质询：「咱们到底有没有解决真实的 4D 高斯效果渲染？本地有哪些真实 4DGS 模型、真实画质有效画质的？社区有几种 4D 高斯格式、咱们支持几种？本地必须有通用 4D 模型并能真实渲染。避免飘逸、拖拽镜头各种角度查看别老跳飘逸感，之前几次模型频繁乱动。」
>
> 纪律：所有结论落到 file:line 或可复跑判据；**不把「转换链支持」说成「浏览器能打开」**，不把「静态场景 + 相机环绕」说成「物体 4D 运动」。

---

## 0. 结论摘要（先看这里）

| 质询 | 诚实结论 |
|---|---|
| 是否解决真实 4DGS？ | **数据链 + 渲染链已打通**：4DV `.c.ply` 位布局/WGSL 语义经原厂真值校准 R²=1.0；婚礼 HQ 40 万点为真运动 + 真时间门控；`native4d` 由 GPU compute 求值。**但真实画质未被无头环境证明**，需桌面 Chrome + WebGPU 人工看图。 |
| 本地有哪些真实 4DGS？ | 婚礼 3 份有效画质资产（HQ ONNX / native4d ONNX+motion.bin / `.4dgs` 容器）+ 火箭 1 份（80 万点，**静态场景 + 官方相机环绕**）。详见 §2。 |
| 真实/有效画质？ | 见 §3 分级。降级对照 `real/strict`（`dt_clamp=0.2`）明确列为**无效画质**；静态高斯只有 8 点样本，是诚实缺口。 |
| 社区有几种 4D 高斯格式？ | 主流 8 类，见 §4。 |
| web4D 支持几种？能都支持吗？ | **不能全支持，也不该假装全支持**。浏览器直开 8 种（含 `.4dgs`），转换链覆盖 FTGS/TSOG/逐帧 PLY，Gracia `.mint` 范式不兼容。见 §5。 |
| 本地有通用 4D 模型能真渲染吗？ | 有，但"通用"要分两层：自有 `.4dgs` 容器（L0 母版）与 `.ftgs.ply`（社区可移植格式）都有真实婚礼 40 万点产物；见 §6。 |
| 飘逸/乱动解决了吗？ | **已定位三个代码级根因并修复**，静态判据 19/19 锁定（含 4 项阴性对照）。视觉终验仍需用户桌面看图。见 §7。 |

---

## 1. 真实 4DGS 到底解决到什么程度

分三层，避免一句话糊弄：

| 层 | 状态 | 证据 |
|---|---|---|
| **格式解码** | ✅ 解决 | 4DV `.c.ply` = chunk(28×f32) + vertex(6×u32)；`packed_time` 位布局经原厂 WASM 真值校准 R²=1.000000。见 `docs/4DGS研究格式-v1.0.md:21-89` |
| **4D 语义** | ✅ 解决 | `pos(t)=pos0+motion·(t−μT)`、`w(t)=exp(−0.5(t−μT)²/σ²)`，照抄原厂 WGSL。见同文档 `:68-74` |
| **本地渲染** | ✅ 接线完成 | ONNX 契约 `gaussian_f16[N,10]+color_sh[N,48]+num_points`；婚礼 HQ 可见点随 t 变化 66k→86k→65k、位置单调漂移 1.29、无 NaN（`CODEBUDDY.md:160`）；native4d 走 GPU compute，不逐帧推理 |
| **真实画质** | ⚠️ **未做视觉终验** | 无头 SwiftShader 不是 WebGPU 真环境。`verify/render_onnx_preview.py` 只能证伪取景/完整性/飞散，**不能证明 splat 画质**。必须在桌面 Chrome + WebGPU 用 `?model=hq` / `?model=rocket` 看图 |

**关于「4DV 的 4D 是不是真的」——必须把技术、格式、具体资产三层分开（v1.1 修正）**：

1. **4DV.ai 的技术是真 4DGS，不是营销词**：创始人 Jiaming Sun 是 FreeTimeGS（CVPR'25）共同作者；官方用 60 相机阵列 + **连续时空高斯表示**，splat 自带 motion 随时间移动、可任意时刻插值（"无限慢动作"）。这正是本引擎逆向出的 `pos(t)=pos0+motion·(t−μT)` + σT 门控（`docs/4DGS研究格式-v1.0.md:68-74`）。行业资料（radiancefields.com/platforms/4dv-ai、CineD NAB 2026 报道）一致确认。
2. **本地婚礼资产坐实真形变**：`verify/real4dgs-wedding-full.npz` 逐点统计 —— **83.01% 点 motion 非零**（p50=0.199、p99=1.95），σT 中位 0.05s 紧门控。这是真逐点 4D，不是相机动画。
3. **但火箭这个具体资产的主动态是相机轨迹**：`verify/rocket-full.npz` 统计 —— motion 非零仅 36.63%、**p50=0**、σT **65.67% 恒活跃**（≈22026）；原厂 `rocket_18_nosh_settings.json` 的 `animTracks[0].name = "cameraAnim"`，34s 相机 position 从 −251 扫到 +250。`verify/real4dgs-rocket-hq-report.json` 证实 80 万点 / span34 / 取景 center(0,38,0) extent136 / dt_clamp100；报告不含 `zero_motion` 字段，该参数只能从 `docs/4DGS研究格式-v1.0.md:264-269` 复现命令确认。

> **v1.0 表述纠正**：上一版写「火箭不是真 4D」过于绝对，容易误导成"4DV 的技术是假 4D"。准确说法是：**4DV 的格式与技术是真 4DGS；火箭资产用这个真 4DGS 格式存了一个以相机运动为主的场景**，其逐点形变弱且含极端离群点（原始 motion max 144 世界单位/秒），本地导出才选 `--zero-motion` 让画面可用。7 段 `pos0` bbox 完全相同、Y_p50 不随段序递增，可见点随 t 从 36.5 万→19.6 万（塔架常驻、火箭本体门控消失）。

---

## 2. 本地真实 4DGS 模型清单

全部位于 `engine/public/models/`（文件大小为本机实测）：

| 文件 | 点数 | 大小 | 来源/语义 | 动态性 |
|---|---|---|---|---|
| `real4dgs-wedding-hq.onnx` | 400,000 | 177.6 MB | 4DV `.c.ply` 解码，去降级参数 | **真运动 + 真时间门控** |
| `native4d-wedding.onnx` + `native4d-wedding.motion.bin` | 400,000 | 177.6 + 4.8 MB | 静态基准 + 运动学，GPU compute 求值 | **真运动（原生 4D）** |
| `4dgs/native4d-wedding.4dgs` | 400,000 | 19.25 MB | 自有容器单文件（POS0/COV6/OPAC/SH0C/MOTN/MUT0/SGMT） | **真运动（单文件）** |
| `real4dgs-rocket-hq.onnx` | 800,000 | 355.2 MB | 4DV 7 段聚合，官方 34s 相机动画 | ❌ **静态场景 + 相机环绕**（`--zero-motion`） |
| `real4dgs-wedding.onnx` / `-strict.onnx` | 120,000 | 各 53.3 MB | 降级对照（`dt_clamp=0.2`、`σ²` 钳制） | 近似静止，**无效画质** |
| `web4d-4dgs.onnx` | 24,000 | 10.75 MB | Visionary 程序化合成 | 验证用，非真实采集 |
| `from-4dgs-demo.onnx` + motion.bin | 1,200 | 0.53 MB | 容器往返测试样本 | 测试用 |
| `compliant/gaussian/sample-8points.{ply,splat}` | 8 | <1 KB | 静态高斯格式测试 | **微型样本，非真实案例** |

另有离线转换产物（`verify/out/`，不是浏览器直接资产）：`native4d-wedding.4dgs` 19.25 MB、`rocket-hq.4dgs` 33.46 MB、`wedding.ftgs.ply` 35.2 MB、`rocket.ftgs.ply` 70.4 MB、`wedding.tsog` 8.11 MB、`rocket.tsog` 11.35 MB。

---

## 3. 真实画质 / 有效画质分级

| 等级 | 资产 | 判据 |
|---|---|---|
| **A · 有效真 4D** | wedding HQ、native4d（ONNX+motion）、`.4dgs` 容器 | 去降级：`--dt-clamp 100 --sigma-clamp 0 --max-scale 0 --span 11 --start -1.2`；可见点随时间变化、位置单调漂移、无 NaN、离线投影主体完整无飞散 |
| **B · 真 4DGS 格式，但资产动态以相机为主** | rocket HQ | 取景对齐原厂（视野 136 单位）、80 万点完整；原始 motion p50=0、65.67% 恒活跃，本地 `--zero-motion`，动态由相机轨迹 + σT 门控表达 |
| **C · 降级对照（无效画质）** | `real` / `strict` | `dt_clamp=0.2` 砍运动、`σ²` 下界钳制塌成静态云、12 万点；只作 A/B 对照 |
| **D · 验证/样本** | `proc`、`from-4dgs-demo`、8 点样本 | 证明格式/链路，不代表画质 |

> 关于"离群点甩飞"：`docs/功能与操控性能审计-v1.0.md:370-383` 已用反算证伪——可见且位移 >0.2 的点仅 9/40 万，`dt_clamp` 从 100 收回 1.0s 的画面收益可忽略，`--motion-clip-pct` 与重生成 HQ 均**否决**。所以"飘逸"不是离群点造成的，见 §7。

---

## 4. 行业社区 4D 高斯格式（8 类）

| # | 格式/框架 | 许可 | 语义 | web4D 关系 |
|---|---|---|---|---|
| 1 | **4DV.ai** `.c.ply` | 闭源 | chunk + 6×u32 packed，线性运动 + 时间门控（FreeTimeGS 血统） | 已逆向解码，本地资产源头 |
| 2 | **FreeTimeGS** `.ftgs.ply` v1 | AGPL-3.0 | `velocity / time / log_duration`，与自有容器**同构** | L0 零损失双向直映（`tools/4dgs/ftgs_ply.py`） |
| 3 | **4DGaussians** (CVPR'24) | Apache-2.0 | 逐帧 `time_XXXXX.ply`，六维变换 | L1 拟合（`tools/4dgs/sequence_fit.py`） |
| 4 | **4DGT / Instant4D** | CC BY-NC / — | 逐帧 PLY / ckpt | L1 同路径；4DGT 禁商用 |
| 5 | **TSOG v1** `.tsog` | Apache-2.0 | ZIP + 无损 WebP + codebook，播放规范 | L1 有损导出（`tools/4dgs/tsog_export.py`），官方 validator PASS |
| 6 | **Visionary ONNX** | Apache-2.0 | Gaussian Generator 契约 | 引擎底子，契约参考 |
| 7 | **静态 3DGS** `.ply/.splat/.spz/.sog/.ksplat/.compressed.ply` | 各自开源 | 无时间通道 | 浏览器可直开（仅静态） |
| 8 | **Gracia** `.mint` (rigel v4) | 闭源 | 神经体渲染体积视频，**非高斯** | L2 不支持，原厂 iframe 保留 |

---

## 5. web4D 支持矩阵（关键：转换链 ≠ 浏览器直开）

| 格式 | 浏览器主画布直开 | 离线转换链 | 说明 |
|---|---|---|---|
| `.onnx` | ✅（独立 ONNX 分支） | — | 生产契约 |
| `.4dgs` | ✅ | ✅ 母版 | v0.9.28 真接线，`FourDgsLoader` |
| `.ply` / `.compressed.ply` | ✅ | ✅ | 静态 |
| `.splat` / `.spz` / `.sog` / `.ksplat` | ✅ | ✅ | 静态 |
| `.ftgs.ply` | ❌ **不能直接拖** | ✅ L0 零损失 | 以 `.ply` 结尾会被 `PLYLoader` 当**静态**读，时间维丢失；须先 `ftgs_ply.py import` 转 `.4dgs` |
| `.tsog` | ❌ | ✅ L1 导出 | 只导出，不回读浏览器 |
| 逐帧 PLY（4DGaussians/4DGT/Instant4D） | ❌ | ✅ L1 拟合 | `sequence_fit.py` → `.4dgs` |
| GLB / glTF | ❌（架构决策） | — | 由实验室 Three.js WebGL 渲染，不进主画布；网格动画（CesiumMan/Fox 等）走这条路 |
| `.mint`（Gracia） | ❌ | ❌ L2 | 范式不兼容，需从解码帧重做 3DGS（研究级 + IP 风险） |

**真源**：`engine/src/io/universal_gaussian_loader.ts:16-22, 52-58`（7 种分发）+ `docs/spec/4dgs-container-v0.1.md:408-424`（L0/L1/L2 分级）。

---

## 6. 通用 4D 模型本地是否具备

具备，但要按"通用"的两层含义分别看：

- **自有通用母版**：`.4dgs` 容器 19.25 MB（400k 点），静态语义与 `.spz` v4 一一对应，忽略时间 section 即为合法静态高斯场；可从 ONNX、FTGS、逐帧 PLY 多源汇入（`tools/4dgs/`）。
- **社区可移植格式**：`.ftgs.ply` v1 真实婚礼 400k 产物 35.2 MB；FreeTimeGS 官方 README 定义的格式，往返后 `POS0/MOTN/MUT0/SGMT/SH0C` **逐位相同**（Σ 相对误差 1.7e-7）。
- **缺口**：静态 3DGS 只有 8 点样本，没有真实采集案例；这是"通用模型本地必须有"尚未完全兑现的部分，需从真实资产导出补齐。

---

## 7. 「飘逸 / 乱动 / 拖拽跳变」根因与修复

| # | 根因（原代码位置） | 机制 | 修复 |
|---|---|---|---|
| 1 | 所有资产默认 `autoOrbit: true`（web4d-boot.ts:62-111） | 物体本身在动，相机还每帧绕 target 转（周期=资产时长）＝双重运动，肉眼"飘逸" | 只有 `proc`（合成）与 `rocket`（静态场景+官方相机动画）保留 true；婚礼/native4d/容器全部改 false |
| 2 | 旧 `pauseAutoOrbit()` 只按 pointerdown 设 `now+3500ms`（旧 :558） | 拖拽超过 3.5s 后，环绕在**用户仍按着鼠标**时恢复，与 `CameraController.update()`（controller.ts:96-129）同时写 `cam.positionV` → 跳变 | `orbitHeld`：按下即无限让位；`pointerup`/`pointercancel` 松手后才恢复，并等 1200ms 让 controller 惯性（`applyDecay`）衰减；只认画布指针，点 UI 不打断 |
| 3 | 加载后 60ms/600ms 无条件 `applyCamera()`（旧 :993-997） | 用户已拖拽接管视角，仍被强制拉回 `DEFAULT_CAMERA` 且 `orbitYawInited=false` → "频繁乱动" | `userTookControl` 守卫；`resetView`（按钮 + 协议）显式清标志才交还控制权 |
| 4 | 内嵌模式宿主 view 与本地环绕双写 | 已由 `EMBED` 守卫规避（`autoOrbitStep` 直接 return） | 保持不动，不引入回归 |

**附带的诚实边界**：行业固有的时间门控闪烁（`w(t)` 对窄 σT 点的渐入渐出）是 4DGS 表示本身的特性，不是本项目的 bug；本项目已通过真实 σ（不钳制）保留正确时间语义，不能为了"看着稳"把它钳回静态云。

**兜底开关**：任何资产都可用 `?orbit=0` 强制关闭环绕、`?orbit=1` 强制开启（此前只在宿主注入模式支持，v0.9.29 扩展到内置资产）。按钮初始文案现在跟随真实状态。

---

## 8. 验收判据与阴性对照

| 判据 | 结果 |
|---|---|
| `verify/check_orbit_stability.py` | **19/19**（15 判据 + 4 项阴性对照） |
| 阴性对照 N1–N4 | 去掉按住守卫 / 去掉机位守卫 / HQ 恢复叠加环绕 / 去掉松手监听 → **全部必红** |
| `npx tsc --noEmit`（渲染器） | EXIT 0 |
| `verify/check_embed_protocol.mjs` | 56/56（engine=0.9.29，G6/G7 版本同源） |
| `verify/check_assets_lab.py` | 13/13 |
| `verify/check_single_entry.py` | 11/11 |

> 判据自身迭代实录：首版用 `if (orbitHeld) return;` **子串 `in`** 判断，把守卫注释掉后子串仍在文本里 → 阴性对照假绿。改为行首正则 `^\s*if \(orbitHeld\) return;` 后必红。这再次验证「阴性对照必须真的能红」的纪律。

---

## 9. 待用户动作（视觉终验）

1. 桌面 Chrome + WebGPU 打开 `?model=hq`：看人物运动是否连续、无 splat 拉丝/闪烁。
2. 打开 `?model=wedding4d` 与 `?model=c4d`：确认 GPU compute 求值的原生 4D 与容器同源。
3. 打开 `?model=rocket`：确认是"真 4DGS 格式存的相机主导场景 + σT 门控"，物体逐点形变弱（motion p50=0），不是"假 4D"。
4. 在任一资产上**按住左键拖拽超过 5 秒**：确认环绕不抢回相机；松手 1.2s 后才恢复。
5. 对比 `?orbit=0`：确认真运动资产关掉环绕后"飘逸感"消失。

> 本轮遵守用户取消后台 dev-server 的反馈，**全程未重启服务**；上述视觉项需用户自行启动后确认。

---

## 10. 资产类型标识（v1.1 新增 · 回应用户"分不清 4D 高斯还是 3D 高斯"）

用户看到截图里 CesiumMan 有 `animation_0 (2.00s)` 播放条，担心把它当 4DGS。根因是界面只写"动画 1 clip"，**没写它根本不是高斯**。现加统一标识：

| 类型 | 标识文字 | 出现位置 | 技术事实 |
|---|---|---|---|
| **4DGS** | `4DGS · 高斯` / `真 4D` | 主渲染器下拉（全部 7 项前缀 `4DGS ·`）、格式矩阵 | ONNX / `.4dgs`，运动学 + σT 时间门控，GPU compute |
| **静态 3DGS** | `静态 3DGS · 高斯` | 格式矩阵、gaussian-native 资产卡片 | 无时间维，不是 4D |
| **网格动画** | `网格动画 · 非高斯` | 资产卡片 chip、当前模型徽标、信息面板、格式矩阵 | glTF 骨骼 / morph，Three.js WebGL |
| **静态网格** | `静态网格 · 非高斯` | 资产卡片 chip、徽标、信息面板 | glTF 静态，Three.js WebGL |
| **2D 帧序列** | `2D 图片 · 非 3D 非高斯` | 格式矩阵 | Canvas 2D 图片淡入，无深度无投影 |

**唯一真源**：`engine/src/assets-lab/main.ts::kindOfAsset()` 返回 `short/long/cls/isGaussian/is4D` 五元组，卡片 chip、徽标、信息面板三处共用，禁止各处另写判断。硬规则：`skeletal-animation` / `morph-target` / `animation-clip` / 任何带 `animations` 的 glTF → **一律"非高斯"**；只有 `gaussian-native` 才是高斯（且是静态 3DGS）。

**火箭下拉也按新证据改写**：`4DGS · 4DV 火箭 HQ（运动以官方相机轨迹为主）`，婚礼 HQ 标 `真逐点运动 83%`。验收见 `check_assets_lab.py` S14 与 `probe_assets_lab.cjs` V22。
