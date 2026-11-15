# 4DGS 容器格式规范 v0.1（`.4dgs`）

> 状态：**草案 / Draft，可被参考实现完整读写**
> 版本：0.1（2026-11-15）
> 参考实现：`tools/4dgs/4dgs_ref.py`（Python）、`4dgs-viewer/src/io/4dgs_container.ts`（TypeScript）
> 一致性判据：`verify/check_4dgs_container.py`、`verify/check_4dgs_ts.mjs`

---

## 0. 这份规范是什么、不是什么

**是**：一个**动态高斯泼溅（4D Gaussian Splatting）资产的单文件容器**，让「静态属性 + 时间演化参数」一次下载、一次上传 GPU、seek 时只改一个 uniform。

**不是**：不是新的渲染算法，不是新的量化方案，也**不自称行业标准**。标准是被采用出来的——本规范只做两件事：(1) 把已有的公开语义（3DGS 静态属性 + FreeTimeGS 的运动学三元组）用一套确定字节布局固定下来；(2) 提供两份独立实现，证明这份布局**不依赖任何单一代码库**就能被读通。

三条设计原则（违反任何一条即视为本规范的缺陷，不是实现的自由度）：

| # | 原则 | 为什么 |
|---|---|---|
| P1 | **超集而非新格式**：静态部分与 `.spz` v4 语义一一对应；忽略时间 section 得到的是合法的静态高斯场 | 新格式没人读；能被现有 3D 解码器降级读取才有扩散可能 |
| P2 | **静态零损失**：`POS0`/`COV6`/`OPAC` 以 float32 原样存储，不做量化 | 量化会立刻分裂生态（每个实现一套量化表＝互不兼容）；体积问题交给通用压缩解决 |
| P3 | **时间通道 = GPU 契约精度**：`MOTN`/`MUT0`/`SGMT` 用 binary16 | 与 WebGPU storage buffer 的 12 B/点 契约精度一致，容器可**字节级无损**还原运行时缓冲 |

---

## 1. 与既有标准的关系

| 既有物 | 关系 | 本规范的态度 |
|---|---|---|
| `.ply` 3DGS | 源数据形态 | 只作输入，不作交付格式（体积大 10×、无索引） |
| `.spz` v4（Niantic） | **语义对齐对象** | 静态属性的**含义**照抄（位置/尺度/旋转/不透明度/SH），但字节布局允许 `SPZ4` section 整块透传（见 §5.13），不重造量化 |
| `.sog` / PC-SOGS（PlayCanvas） | 同类思路 | 借鉴「分级 + 属性分块」的组织方式 |
| `KHR_gaussian_splatting`（Khronos glTF 扩展） | 互操作目标 | 未来的 `KHR_gaussian_splatting_animation` 提案应能由本容器**无损映射**；字段命名刻意与其对齐 |
| FreeTimeGS（CVPR 2025） | **语义来源** | 只借 `motion / μt / σt` 三个量的**数学定义**，**不引用其代码**（AGPL-3.0，见 §9） |
| MPEG 动态高斯 | 长期路径 | 本容器 + 参考实现可作为「测试素材 + 参考解码器」递交 |

---

## 2. 术语

| 符号 | 含义 | 单位 |
|---|---|---|
| `N` | 高斯基元数量 | 个 |
| `pos0` | 参考位置（`t = μt` 时的位置） | 世界坐标 |
| `motion` | 速度矢量 `d pos / dt` | 世界坐标 / 秒 |
| `μt` (muT) | 时间窗中心 | 秒 |
| `σt` (sigmaT) | 时间窗半宽；`σt ≤ 0` 表示**恒活跃**（无时间窗） | 秒 |
| `sh` | 球谐系数，列数 `3×(deg+1)²` | 无量纲 |
| `cov6` | 上三角协方差 `[xx, xy, xz, yy, yz, zz]` | 世界尺度² |
| `t` | 资产时域内的时刻，`t ∈ [start_time, start_time + duration]` | 秒 |

**时间语义**（与 FreeTimeGS 定义一致，纯数学契约）：

```
pos(t)     = pos0 + motion · (t − μt)                    ... (1)
w(t)       = exp( −0.5 · (t − μt)² / σt² )   , σt > 0    ... (2)
w(t)       = 1                               , σt ≤ 0    ... (3)
opacity(t) = opacity · w(t)                              ... (4)
```

> 规范只固定 (1)~(4)。「`w(t)` 低于阈值就不参与排序」是**渲染器策略**，不是格式语义——不同渲染器可以有不同 gate。

---

## 3. 文件布局

```
偏移 0                     ┌──────────────────────────────┐
                          │ Header（32 B，定长）           │
toc_offset ───────────────├──────────────────────────────┤
                          │ TOC：sectionCount × 32 B       │
                          ├──────────────────────────────┤
                          │ padding 到 64 B 边界           │
section.data_offset ──────├──────────────────────────────┤
                          │ section 数据（每段 64 B 对齐） │
                          │ ...                          │
                          └──────────────────────────────┘
```

所有多字节整数为**小端**（little-endian），与 WebGPU / x86 / ARM 默认一致，读取端无需字节交换。

### 3.1 Header（32 字节）

| 偏移 | 长度 | 字段 | 类型 | 说明 |
|---:|---:|---|---|---|
| 0 | 4 | `magic` | ASCII | 固定 `"4DGS"`（`34 44 47 53`） |
| 4 | 1 | `version_major` | u8 | 主版本，**读取端必须精确匹配**（当前 `0`） |
| 5 | 1 | `version_minor` | u8 | 次版本，读取端可向前兼容（当前 `1`） |
| 6 | 2 | `flags` | u16 | 见 §3.3 |
| 8 | 4 | `num_points` | u32 | `N` |
| 12 | 1 | `sh_degree` | u8 | SH 阶数 `0..3`，决定 `SH0C` 列数 |
| 13 | 1 | `pos_encoding` | u8 | `0`=f32（v0.1 唯一合法值），`1`=f16 / `2`=q24 保留 |
| 14 | 1 | `time_encoding` | u8 | `0`=f16（v0.1 唯一合法值），`1`=f32 保留 |
| 15 | 1 | `align_log2` | u8 | section 数据区对齐的以 2 为底对数，默认 `6`（64 B） |
| 16 | 4 | `start_time` | f32 | 时域起点（秒） |
| 20 | 4 | `duration` | f32 | 时域长度（秒） |
| 24 | 4 | `section_count` | u32 | TOC 条目数 |
| 28 | 4 | `toc_offset` | u32 | TOC 起始偏移，v0.1 固定 `32` |

### 3.2 TOC 条目（32 字节 / 条）

| 偏移 | 长度 | 字段 | 类型 | 说明 |
|---:|---:|---|---|---|
| 0 | 4 | `fourcc` | ASCII | section 标识，必须在 §5 表中登记；**未登记一律拒绝**（v0.1 严格模式） |
| 4 | 1 | `codec` | u8 | `0`=raw，`1`=deflate(zlib)，`2`=zstd（保留，v0.1 未实现） |
| 5 | 3 | `reserved` | — | 必须为 0 |
| 8 | 4 | `raw_size` | u32 | 解压后字节数 |
| 12 | 4 | `stored_size` | u32 | 文件内实际存储字节数 |
| 16 | 8 | `data_offset` | u64 | 绝对偏移，`64 B` 对齐 |
| 24 | 4 | `crc32` | u32 | **存储字节**的 CRC-32（IEEE 802.3，多项式 `0xEDB88320`） |
| 28 | 4 | `reserved` | — | 必须为 0 |

### 3.3 flags

| 位 | 名称 | 含义 |
|---:|---|---|
| 0 | `HAS_MOTION` | 存在 `MOTN`/`MUT0`/`SGMT`（三者必须同时存在） |
| 1 | `HAS_TIMELINE` | 存在 `TLIN` |
| 2 | `HAS_CAMERA` | 存在 `CAMT` |
| 3 | `QUANTIZED_POS` | 位置被量化（v0.1 保留，必须为 0） |
| 4 | `HAS_INDEX` | 存在 `CHNK` |
| 5 | `HAS_SPZ_BLOB` | 存在 `SPZ4` |
| 6 | `HAS_COLOR_AMP` | 存在 `SHAM`（非规范扩展） |

**双向一致性要求**：`flags` 与 section 必须互相印证。存在三元组却没置 `HAS_MOTION`，或置了 `HAS_MOTION` 却缺任一 section，**都必须被拒绝**（只查一个方向是常见漏洞，见 §8 阴性对照 E6/E7）。

---

## 4. 编码与校验规则

| 编号 | 规则 |
|---|---|
| R1 | section 数据区按 `1 << align_log2` 对齐；对齐填充字节必须为 `0` |
| R2 | 压缩是**每 section 独立**的；编码器**只有省下 >5% 才压缩**，避免小 section 反膨胀 |
| R3 | `crc32` 覆盖存储字节（压缩后），解码端必须先校验再解压 |
| R4 | 同一输入集合 → 必须产出**完全相同的字节串**（section 按 §5 表顺序写出、无时间戳、无随机数），以支持可重现构建与内容寻址 |
| R5 | 读取端遇到未登记 `fourcc`、未实现 `codec`、`version_major` 不匹配，**必须报错而不是猜测** |
| R6 | 任何 section 的解码后元素数必须能整除 `(点数 × 列数)`，且点数必须等于 `num_points` |

---

## 5. Section 规格表

`cols` 为每点元素数；`dtype` 为存储类型。

| fourcc | 语义名 | dtype | cols | 必需 | 说明 |
|---|---|---|---:|---|---|
| `POS0` | `pos0` | f32 | 3 | ✔ | 参考位置，世界坐标 |
| `QUAT` | `quat` | f32 | 4 | ✕ | 四元数 `xyzw`；与 `SCL0` 配套，或改用 `COV6` |
| `SCL0` | `scale` | f32 | 3 | ✕ | 各轴线尺度（**线性值，非 log**） |
| `COV6` | `cov6` | f32 | 6 | ✕ | 上三角协方差 `[xx,xy,xz,yy,yz,zz]`，渲染器可直读 |
| `OPAC` | `opacity` | f32 | 1 | ✔ | 不透明度，`[0,1]` |
| `SH0C` | `sh` | f16 | `3(deg+1)²` | ✔ | SH 系数，列数由 `sh_degree` 决定 |
| `SHAM` | `sh_amp` | f16 | `3(deg+1)²` | ✕ | **非规范扩展**：颜色正弦调制振幅（web4D 实验通道，其它实现可忽略） |
| `MOTN` | `motion` | f16 | 3 | 动态必需 | 速度矢量 |
| `MUT0` | `mu_t` | f16 | 1 | 动态必需 | 时间窗中心 |
| `SGMT` | `sigma_t` | f16 | 1 | 动态必需 | 时间窗半宽；`≤0` = 恒活跃 |
| `TLIN` | `timeline` | bytes | — | ✕ | UTF-8 JSON：`{fps, start_time, duration, loop}` |
| `CAMT` | `camera` | bytes | — | ✕ | UTF-8 JSON：相机样条关键帧（`position`/`target`/`time`） |
| `CHNK` | `chunks` | u32 | 4 | ✕ | `(n,4)`：`[t_start_q, t_end_q, point_start, point_count]`，时间分块流式索引 |
| `SPZ4` | `spz` | bytes | — | ✕ | 完整 `.spz` v4 文件字节，供 3D 生态直读（整块透传，不做二次编码） |

**必需集合**：`POS0` + `OPAC` + `SH0C`。
**动态三元组**：`MOTN` + `MUT0` + `SGMT`，**要么都有，要么都没有**。

### 5.1 精度声明

| 数据 | 精度 | 量化误差上界 |
|---|---|---|
| 位置 / 协方差 / 不透明度 | f32 | 0（逐位保真） |
| SH 系数 | f16 | 相对 `2⁻¹¹` |
| `μt` | f16 | 在 `8.8 s` 处约 `7.8 ms`；`σt` 中位 `0.045 s` 处约 `3×10⁻⁵ s` |
| `motion` | f16 | 相对 `2⁻¹¹` |

> `μt` 的 f16 误差（毫秒级）在肉眼可辨的下限以下；若未来需要亚毫秒对齐，用 `time_encoding=1`（f32）而不是偷偷加私有 section。

---

## 6. 与运行时契约的桥接

### 6.1 → 引擎 `motion.bin`（12 B/点）

容器的时间三元组可**字节级无损**重组成 WebGPU 顶点求值缓冲：

```
word0 = pack2x16(motion.x, motion.y)      // 低半字 = x，高半字 = y
word1 = pack2x16(motion.z, mu_t)
word2 = pack2x16(sigma_t, 0)
```

即每点 3 × u32 = 12 B。`pack2x16` = 两个 IEEE-754 binary16 顺序拼进一个 u32（小端）。

> 该契约与 `4dgs-viewer/src/shaders/preprocess.wgsl` 的 `read_motion_kinematics()` 逐字对应。
> 验收判据：容器重组结果与流水线产物 `native4d-wedding.motion.bin` **逐字节相同**（`4,800,000 B` = 400,000 × 12）。

### 6.2 → ONNX Gaussian Generator（降级视图）

现有 `gaussian_f16[N,10] + color_sh[N,48]` 契约可由容器**降级生成**：

```
gaussian_f16[:, 0:3] = pos0        (t 固定为 μt)
gaussian_f16[:, 3]   = opacity
gaussian_f16[:, 4:10]= cov6
color_sh[:, 0:3]     = sh（deg=0 时），其余补 0
```

也就是说：**容器是源，ONNX 是它的一个视图**。反过来说不成立——ONNX 每个时刻要重算 46.4 MB，容器每帧只传 16 B。

### 6.3 陷阱：从「降级基线 ONNX」反算时间通道会被钳制值污染

不是所有 ONNX 都带着真实时间参数。项目里存在**为跑得动而做过 clamp 的降级基线**，其 `INV_SIGMA2` 已被压到固定区间：

| 资产 | `INV_SIGMA2` 分布 | 反算 `σT` | 与真实值对比 |
|---|---|---|---|
| `native4d-wedding`（降级基线） | **92.9% 的取值精确落在 `[0.5, 50]` 两端** | `[0.1414, 1.4142]` | 真实 `σT` 中位 `0.045` → **门控宽 3 倍以上** |
| `real4dgs-rocket-hq`（原始参数） | `7.9e-10 … 3.7e5` 连续分布 | `[0.0016, 35562]` | 与原始一致 |

用被钳制的 `σT` 打包，容器里的资产会退化成「几乎静止的云」——而且**不报错、不花屏**，只是画面对不上。

因此参考实现内置了检测：落边界比例 > 30% 时**告警**并要求改用 `--motion`；`--static-only` 可显式产出 3D 降级容器，避免把错误的时间参数固化进容器。

> 方法论：**「能解出数值」不等于「解出的是真值」**。凡是经过降级流水线的中间产物，都要先判断它是否被 clamp 过，再决定能不能当源。

---

## 7. 降级与互操作

| 场景 | 行为 |
|---|---|
| **纯 3D 阅读器**（不认识 4D） | 忽略 `MOTN/MUT0/SGMT`，按 `POS0/OPAC/SH0C` 渲染 → 得到 `t = μt` 时刻的静态高斯场。**画面正确、只是不动**，不是花屏 |
| **有 `SPZ4` 的资产** | 直接把 `SPZ4` 段写盘成 `.spz`，交给 Spark / PlayCanvas / SuperSplat |
| **不认识 `SHAM`** | 忽略即可（非规范扩展） |
| **未来量化位置** | 读 `pos_encoding != 0` → v0.1 实现必须报错，而不是按 f32 误读 |

---

## 8. 一致性判据（可执行）

### 8.1 正向判据

| 编号 | 判据 | 实测值（婚礼 400k） | 实测值（火箭 800k） |
|---|---|---|---|
| A | 同输入两次打包字节相同 | sha256 `79557661…` 一致 | 一致 |
| B | `POS0`/`COV6`/`OPAC` 与源 ONNX initializer **逐位相同** | 全 ✔ | 全 ✔ |
| B' | `SH0C` 落在 f16 单 ulp 内 | `max\|Δ\| = 4.88e-04` | 同 |
| C | 容器 → `motion.bin` **逐字节相同** | `4,800,000 B` 一致 | `9,600,000 B` 一致 |
| C' | `μt` 与源一致 | `max\|Δ\| = 3.9 ms`（f16 量化本身） | 极值 `[-50, 31.375]` 一致 |
| D | 剥掉时间通道后仍可读、静态属性不变 | 15.69 MB 静态容器 | — |
| E | **两份独立实现**（Python / TypeScript）读同一文件结果一致 | 文件 sha256、TOC 全字段、motion_bin sha256、pos0/opac/sh 字节 sha256 全等 | 同 |

**体积**（含 6.2 的压缩策略）：

| 资产 | 容器 | ONNX 基线 | 倍数 | 备注 |
|---|---:|---:|---:|---|
| 婚礼 400k / 11 s | **19.25 MB** | 177.60 MB | **9.2×** | `SHAM`/`MOTN` 压缩后仅 0.00–2.21 MB |
| 火箭 800k / 34 s | **33.46 MB** | 355.20 MB | **10.6×** | `MOTN` 全零 → deflate 后 0.00 MB（证明按 section 独立压缩有效） |

### 8.2 阴性对照（改回旧写法必须变红）

| 编号 | 篡改 | 必须的结果 | 实测 |
|---|---|---|---|
| E1 | 翻转 `POS0` 数据 1 字节 | CRC 失败 | ✔ 拒绝 |
| E2 | 截断尾部 1024 B | 越界 | ✔ 拒绝 |
| E3 | `num_points + 1` | 点数不符 | ✔ 拒绝 |
| E4 | `fourcc` 改 `ZZZZ` | 未登记 section | ✔ 拒绝 |
| E5 | `codec = 2`（未实现） | 拒绝 | ✔ 拒绝 |
| E6 | flags 抹掉 `HAS_MOTION`（section 仍在） | 双向一致性 | ✔ 拒绝 |
| E7 | `section_count` 8→6（三元组残缺） | 三元组语义 | ✔ 拒绝 |

> E6/E7 是「只查一个方向」的经典漏洞。任何新增语义校验，都必须能举出**两个方向各一条**的阴性对照。

### 8.3 复现

```bash
# 打包 + 正向判据 + 阴性对照
.venv/Scripts/python.exe verify/check_4dgs_container.py \
  --onnx 4dgs-viewer/public/models/native4d-wedding.onnx \
  --motion 4dgs-viewer/public/models/native4d-wedding.motion.bin

# 双实现对照（依赖上一步产出的 container-summary.json）
node verify/check_4dgs_ts.mjs
```

---

## 9. 合规声明

| 项 | 声明 |
|---|---|
| 本规范文本 | 随项目以 **Apache-2.0** 提供，欢迎实现与提案 |
| 参考实现 | 纯自研，**未复制**任何 AGPL / CC BY-NC 代码 |
| FreeTimeGS | **只引用论文定义的数学式 (1)~(4)**，不 vendor 代码。`vendors/FreeTimeGS` 仅供参阅，`4dgs-viewer/src` 零引用 |
| 4DGT | CC BY-NC 4.0，禁商用，同样零引用 |
| 底层渲染内核 | Visionary（Apache-2.0，上游 commit `76a2b93`），改动清单见 `4dgs-viewer/src/UPSTREAM.md` |
| 测试资产 | 婚礼/火箭数据版权归 4DV.ai，**仅本机技术验证，不入库、不再分发、不得商用** |

---

## 10. 未决问题（v0.2 候选）

| # | 问题 | 现状 | 候选方案 |
|---|---|---|---|
| Q1 | `zstd` 压缩 | 只做 deflate | 全属性块 zstd，浏览器侧 `DecompressionStream('zstd')` 尚未普遍可用，需 WASM 兜底 |
| Q2 | 位置量化 | f32 保真但体积 4.8 MB/400k | `pos_encoding=2`：24-bit 定点 + 逐块 AABB（沿用 4DV chunk 思路），**必须公布量化表**才不分裂生态 |
| Q3 | `CHNK` 语义细则 | 只定了字段位置 | 需要定「块内 `point_start` 是否允许重排」「块间是否允许重叠」 |
| Q4 | 相机轨道 `CAMT` | 只定了「JSON」 | 需要把 4DV `animTracks` 的样条类型（Hermite？Catmull-Rom？）写成规范，否则同一 JSON 不同实现轨迹不同 |
| Q5 | `SPZ4` 生成 | 只定透传 | 需要接一个 SPZ 写入器（Spark/Niantic）实测互通 |
| Q6 | glTF 映射 | 未开始 | 起草 `KHR_gaussian_splatting_animation`：`POS0`→`POSITION`，`MOTN/μt/σt`→ animation sampler 的自定义插值器 |
| Q7 | 音频 | 未支持 | 4DV 资产带空间音频；是否复用 `TLIN` 的旁挂 section |

---

## 附：与 `.4dv` 目录束的关系

项目早期方案（`docs/技术方案-v1.0.md` §7）设计过 `.4dv` **目录束**（多文件、带索引），面向「视频序列 + 后置桥接」。本 `.4dgs` 是其**单文件、高斯原生**的演进形态：

| | `.4dv` 目录束 | `.4dgs` 单文件 |
|---|---|---|
| 单位 | 目录 + 多资产 | 单文件 |
| 内容 | 视频序列 / 编解码参数 | 高斯属性 + 时间通道 |
| 传输 | 需多请求 + 清单 | 一次 HTTP Range |
| 状态 | 历史方案，保留文档 | **本规范取代其作为 4D 高斯资产的交付格式** |
