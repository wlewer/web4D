# 4DGS 容器格式规范 v0.1（`.4dgs`）

> 状态：**草案 / Draft，可被参考实现完整读写**
> 版本：0.1（2026-11-15）
> 参考实现：`tools/4dgs/4dgs_ref.py`（Python 容器）、`tools/4dgs/ftgs_ply.py`（FreeTimeGS 互通）、`tools/4dgs/sequence_fit.py`（逐帧序列拟合）、`4dgs-viewer/src/io/4dgs_container.ts`（TypeScript）
> 一致性判据：`verify/check_4dgs_container.py`、`verify/check_4dgs_ts.mjs`、`verify/check_platform_import.py`

---

## 0. 这份规范是什么、不是什么

**是**：一个**动态高斯泼溅（4D Gaussian Splatting）资产的单文件容器**，让「静态属性 + 时间演化参数」一次下载、一次上传 GPU、seek 时只改一个 uniform。

**要解决的真问题不是「再造一个格式」，而是「各平台的模型产物互不兼容」**：FreeTimeGS 存显式运动学、4DGaussians 存形变场只能逐帧导出、4DV 是私有 chunk、Gracia 根本不是高斯。本规范给它们一个**共同的汇点**，并按 **L0 直映 / L1 拟合 / L2 不支持** 三档明确标注保真等级（§7.1），**拒绝假兼容**。

**不是**：不是新的渲染算法，不是新的量化方案，也**不自称行业标准**。标准是被采用出来的——本规范只做两件事：(1) 把已有的公开语义（3DGS 静态属性 + FreeTimeGS 的运动学三元组）用一套确定字节布局固定下来；(2) 提供两份独立实现 + 一份跨平台导入验收，证明这份布局**不依赖任何单一代码库**就能被读通。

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
| **TSOG v1**（OpsiClear-4DGS，Apache-2.0，2026-10-12 发布 1.0.0） | **语义独立验证 + 分发格式** | 它用 ZIP + 无损 WebP + codebook 量化表达**同一个时间模型**（`pos+velocity·(t−center)`、`alpha·exp(−0.5(dt/σ)²)`），且带 MUST/MUST NOT 条款。详见 §7.5：本容器做母版，TSOG 做分发 |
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
| 7 | `HAS_BRAND` | 存在 `BRND`（品牌水印，见 §5.3） |

> 位 8–15 保留，**写出时必须为 0，读取时必须忽略**（不是拒绝）。原因是将来可能出现
> 只影响非语义行为的标志（例如新的水印版本），要求旧读取端硬拒会让「加一个注释性
> 字段」变成 breaking change。这与 `version_major` 的严格策略并不冲突：主版本管的是
> **字节布局能否被正确解释**，而无害标志不影响布局。

**双向一致性要求**：`flags` 与 section 必须互相印证。存在三元组却没置 `HAS_MOTION`，或置了 `HAS_MOTION` 却缺任一 section，**都必须被拒绝**（只查一个方向是常见漏洞，见 §8 阴性对照 E6/E7）。

---

## 4. 编码与校验规则

| 编号 | 规则 |
|---|---|
| R1 | section 数据区按 `1 << align_log2` 对齐；对齐填充字节必须为 `0` |
| R2 | 压缩是**每 section 独立**的；编码器**只有省下 >5% 才压缩**，避免小 section 反膨胀 |
| R3 | `crc32` 覆盖存储字节（压缩后），解码端必须先校验再解压 |
| R4 | 同一输入集合 → 必须产出**完全相同的字节串**（section 按 §5 表顺序写出、无时间戳、无随机数），以支持可重现构建与内容寻址 |
| R5 | 读取端遇到**未登记 `fourcc`**、未实现 `codec`、`version_major` 不匹配，**必须报错而不是猜测**。唯一例外：登记在「可忽略 section」白名单（§5，当前只有 `BRND`）里的 section，**必须跳过**——白名单是闭集，不在集合里就没有例外 |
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
| `BRND` | `brand` | bytes | — | ✕ | 品牌水印 / 来源溯源（UTF-8 JSON，见 §5.3）。**属于可忽略 section** |

**必需集合**：`POS0` + `OPAC` + `SH0C`。
**动态三元组**：`MOTN` + `MUT0` + `SGMT`，**要么都有，要么都没有**。

**section 分两类，读取端的处理方式不同**（这条区分是 v0.1 修订引入的，必须严格执行）：

| 类别 | 成员 | 遇到不理解时 |
|---|---|---|
| **语义 section** | 上表除 `BRND` 外的全部 | **必须报错**（R5） |
| **可忽略 section** | `BRND` | **必须跳过，不得报错** |

理由：水印的存在与否不该影响「能不能播」。如果读取端因为看到一个陌生 fourcc 就拒绝
整个文件，那么任何人只要往别人的文件里塞一个自己的 section 就能拒绝服务——这是比
「忽略未知数据」严重得多的安全属性缺失。但反过来，若对所有未知 fourcc 一律宽容，
损坏文件会被静默当成「少了几个字段」继续渲染，出的是错误的画面而不是错误提示。
两个方向都有代价，所以**只在白名单上宽容**（`IGNORABLE_FOURCC` 闭集），
未登记且不在白名单的 fourcc 仍然硬拒。见 §8 判据 K6 / E22 的正反对照。

### 5.1 精度声明

| 数据 | 精度 | 量化误差上界 |
|---|---|---|
| 位置 / 协方差 / 不透明度 | f32 | 0（逐位保真） |
| SH 系数 | f16 | 相对 `2⁻¹¹` |
| `μt` | f16 | 在 `8.8 s` 处约 `7.8 ms`；`σt` 中位 `0.045 s` 处约 `3×10⁻⁵ s` |
| `motion` | f16 | 相对 `2⁻¹¹` |

> `μt` 的 f16 误差（毫秒级）在肉眼可辨的下限以下；若未来需要亚毫秒对齐，用 `time_encoding=1`（f32）而不是偷偷加私有 section。

### 5.2 SH 列序（`SH0C` / `SHAM`）

列序**与 3DGS / FreeTimeGS 的 PLY 完全一致**，不另立一套：

```
[f_dc_0, f_dc_1, f_dc_2,              ← 0 阶（DC）：R, G, B
 f_rest_0 … f_rest_{K-1},             ← 1..deg 阶 R 通道全部系数
 f_rest_K … f_rest_{2K-1},            ← 1..deg 阶 G 通道全部系数
 f_rest_2K … f_rest_{3K-1}]           ← 1..deg 阶 B 通道全部系数
其中 K = (deg+1)² − 1，总列数 = 3(deg+1)²
```

即**通道块优先**（R 块 → G 块 → B 块），与 3DGS `features_rest.transpose(1,2).flatten()`
产生的顺序逐列相同。这样 `.ply ↔ .4dgs` 的 SH 段可以整块 `memcpy`，不需要重排——
「不需要重排」是刻意设计，任何重排都会在不同实现间制造静默错色。

> 反例警示：若按「系数优先」（c0.r, c0.g, c0.b, c1.r, …）排列，数值范围完全合法、
> 解码不报错，只是颜色错乱。**这种错误无法被格式校验发现，只能靠规范把列序钉死。**

---

### 5.3 `BRND` 品牌水印（可忽略 section）

**要解决的问题**：我们的资产一旦发给客户 / 上传到第三方平台 / 被别人二次分发，就再也
无法回答「这份文件出自哪里、是不是我们的管线产出的」。文件名可改、EXIF 式元数据可清，
而**格式内的、与内容绑定的**标记只要还在，就还能回答问题。

**它不解决的问题**（先说清楚，避免被当成功效宣传）：它不是防伪签名，不是 DRM，
不阻止任何人播放或转码。

#### 5.3.1 载荷

UTF-8 JSON 对象，**键序固定**、无空白、纯 ASCII，总长 ≤ 512 B：

```json
{"brand":"d642a93e514ebf10b22d8d920cbc934d","product":"web4D/4DGS","spec":"4dgs-v0.1","bind":"1a2b3c4d"}
```

| 键 | 必需 | 格式 | 说明 |
|---|---|---|---|
| `brand` | ✔ | `^[0-9a-f]{32}$` | 品牌指纹，128 bit，**必须小写、恰好 32 位** |
| `product` | ✔ | 非空串，≤64 | 产出方产品名 |
| `spec` | ✔ | 非空串，≤64 | 产出时遵循的规范版本，如 `4dgs-v0.1` |
| `bind` | ✔ | `^[0-9a-f]{8}$` | 内容绑定值，算法见 §5.3.2 |
| `asset` | ✕ | `^[0-9a-z_-]{1,64}$` | 调用方给定的资产 id（可选，必须**确定性**：同一输入同一 id） |
| `sig` | ✕ | 保留 | 未来非对称签名占位，v0.1 **不得写出**；读取端忽略 |

**校验是严格的**：`brand` 写成大写、带连字符、长度 32 以外的任何形式，读取端**必须拒绝整个
`BRND`**（按「载荷非法」处理，见 §5.3.3）。理由很实际——如果允许 `D642A93E…` 与
`d642a93e…` 并存，那么所有「按 brand 聚合统计」的溯源脚本都会在某一批文件上静默少数一半，
而这种错不会有任何报错。**一个品牌只允许一种书写形式。**

**未知键必须忽略**（前向兼容），且不参与 §5.3.2 的计算——否则未来加一个字段就会让所有
旧文件的绑定全部失配。

#### 5.3.2 内容绑定 `bind`

```
buf = 依次追加 TOC 中**除 BRND 以外**的每个 section（顺序 = TOC 顺序）：
        fourcc         4 B ASCII
        crc32          4 B，小端 u32，取该 section 的 TOC 字段（覆盖**存储字节**）
bind = crc32(buf)      以小写 8 位十六进制表示
```

三个必须遵守的细节：

1. **必须排除 `BRND` 自己**。包含自己就是自引用，谁也算不出来（§8.2 E24 专测这个）。
2. **用 TOC 里的 `crc32` 而不是重算**。两者在合法文件里恒等（R3 已要求校验），但取 TOC 值
   让 `bind` 只依赖头部与目录，不需要解压全部 section —— 一个 400k 点的文件校验水印是
   O(section 数) 而不是 O(点数)。
3. **只依赖 TOC 顺序**。不做排序、不做规范化，那样会让「同一份内容两种打包顺序」产生
   两个 `bind`，反而让溯源变复杂；而 R4 已经要求打包顺序固定。

#### 5.3.3 判定口径（关键：失配不是格式错误）

| 情形 | 处理 | 理由 |
|---|---|---|
| 无 `BRND` | 正常解码，`brand = null` | 未加水印的合法文件不能被判坏（互操作） |
| `BRND` 载荷非法（非 JSON / `brand` 形式不对 / 超长） | **拒绝该 section**，`brand = null`，记录原因 | 这是我们自己的约定，形式错就是写错了，不该猜 |
| `brand` 合法但 `bind` 与实算不符 | **不报错，解码继续**；标记 `brand_binding_ok = false` | 画面正确性由各 section 的 CRC 保证；水印失配只影响溯源结论。若在此处硬拒，等于给攻击者一个「塞一个坏 `BRND` 就让文件不被播放」的拒绝服务手段 |

也就是说：**格式错误抛异常，水印失配只报告**。CLI `verify` 把失配算作失败（退出码 1），
但解码器不抛——两者面向的读者不同。

#### 5.3.4 这个水印能证明什么、不能证明什么

| 能力 | 成立？ | 条件 |
|---|---|---|
| 确认文件由我们的导出管线产出 | **概率性成立** | 因为没有密钥，任何人都能伪造一个结构合法的 `BRND`。它提高的是伪造成本（需要读规范、实现 `bind`），不是不可伪造性 |
| 品牌标不能被直接搬到别的资产上 | **成立** | `bind` 与内容相关；把 A 文件的 `BRND` 贴到 B 文件会失配（§8.2 E23） |
| 内容被改动后能被发现 | 成立，但**冗余** | 每个 section 的 CRC 已经先抓到了。`bind` 的价值在「整包重组」场景：攻击者改了内容并重算了各 section 的 CRC，却没重算 `bind` |
| 防止转码 / 防止被别的播放器播放 | **不成立** | 规范里 `BRND` 属于可忽略 section，删掉它文件仍然完全合法。这是刻意的：水印不该损害互操作 |
| 密码学意义的来源认证 | **不成立** | 需要非对称签名（`sig` 键为将来预留）。落地前不要对外承诺「防盗」 |

#### 5.3.5 其它导出格式上的对应物

水印的价值取决于覆盖面，所以同一 brand 在三条出路上都要落：

| 产物 | 落法 | 影响 |
|---|---|---|
| `.4dgs` | `BRND` section + `flags` bit7 | 主路径 |
| `.ftgs.ply` v1 | 头注释 `comment web4d_brand <hex>` | PLY 读取端一律忽略注释，零风险；FreeTimeGS 官方解析器不受影响 |
| TSOG v1 | **不加** | 官方 `validate-tsog.mjs --require-profile` 对 `meta.json` 字段是严格的，塞私有键会把文件从「合规」变成「不合规」，代价远大于收益 |
| SDK / 播放器 | 协议能力集 `brand` 字段 | 宿主可断言「我连的是正版播放器」，但同样只能算提示，不能算鉴权 |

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

### 6.4 陷阱：导出 `.ftgs.ply` 时照抄 `min_duration 0.02` 会把窄时间窗整体抬宽

这一条是**跨引擎验证才抓到的**，自身闭环永远抓不到。

FreeTimeGS 的官方播放器在读取时做：

```text
duration = max(header.min_duration, exp(log_duration))
```

`min_duration` 是它**训练侧**的常量 `MIN_DURATION = 0.02`（归一化时间单位，见其
`src/freetime_ops.py`），导出脚本会把它写进 header。若我们导出时照抄这个值，凡是
`σt/duration < 0.02` 的点都会被抬宽。

真实 4DV 资产恰好整体落在这一侧：

| 资产 | 活跃点 `σt/D < 0.02` 占比 | 归一化 `σt/D` 中位 | 被抬宽倍数（中位） |
|---|---:|---:|---:|
| 婚礼 400k / 11 s | **79.6%** | `0.004125` | **4.85×** |
| 火箭 800k / 34 s | **48.3%** | — | — |

后果不是报错，而是**该灭的点一直亮**：官方解析器读回后，`α` 的最大绝对偏差
**0.997**（`α ∈ [0,1]`，等于「完全透明」被判成「完全不透明」），画面从「点状生灭」
退化成「整段常亮」。

**为什么自身闭环发现不了**：`.4dgs → .ftgs.ply → .4dgs` 的两端共用同一套对 header
的理解，我们的 reader 不做这个 clamp，于是「往返逐位相同」照样全绿。**自己的 reader
不会告发自己的 writer。**

**正解**：`min_duration` 的语义只是「**该文件**允许的最短 duration」，不是「FTGS 训练
配置的副本」。写该资产真实的归一化下限即可（播放器只校验 `> 0` 且 finite）。FTGS 的
`0.02` 是它自己训练时的观测地板，不是格式强制。

同时 `σt <= 0`（本规范约定的「恒活跃」）**不能**写成 `log(1e-8)`——那会被读成
「只在 μt 一瞬间可见」。要写一个极大的归一化 σ（参考实现用 `1e6`，门控恒为 1），
并在导入端按阈值 `1e5` 还原回 `0`，从而保证 `σt = 0`、真实窄窗、烘焙哨兵 `6e4`
三类值都能**逐位往返**。

> 方法论：**「两边一致」不等于「两边都对」**。闭环的两端若同源，只能证明自洽。
> 必须把其中一端换成第三方实现，才可能暴露对同一字段的不同理解。

---

## 7. 降级与互操作

| 场景 | 行为 |
|---|---|
| **纯 3D 阅读器**（不认识 4D） | 忽略 `MOTN/MUT0/SGMT`，按 `POS0/OPAC/SH0C` 渲染 → 得到 `t = μt` 时刻的静态高斯场。**画面正确、只是不动**，不是花屏 |
| **有 `SPZ4` 的资产** | 直接把 `SPZ4` 段写盘成 `.spz`，交给 Spark / PlayCanvas / SuperSplat |
| **不认识 `SHAM`** | 忽略即可（非规范扩展） |
| **未来量化位置** | 读 `pos_encoding != 0` → v0.1 实现必须报错，而不是按 f32 误读 |

### 7.1 平台支持矩阵（保真等级）

「支持」分三档，**不允许含糊其辞**：

| 等级 | 含义 | 判据 |
|---|---|---|
| **L0 零损失直映** | 字段一一对应，只差单位/编码变换，可逆 | 往返后参数**逐位相同**（f16 段逐位，f32 段逐位） |
| **L1 拟合重建** | 源不含显式运动学，需从采样反解 | 与真值相对误差中位 ≤ 数个百分点，**且必须标注采样条件** |
| **L2 不支持** | 表示范式不同，强行转换等于造假 | 明确拒绝，不做「看起来能播」的假兼容 |

| 平台 / 框架 | 产物 | 等级 | 路径 | 实测 |
|---|---|---|---|---|
| **FreeTimeGS**（CVPR'25，4DV.ai 血统） | `.ftgs.ply` v1 | **L0** | `tools/4dgs/ftgs_ply.py import` | 合成真值 POS0/OPAC `Δ=0`；真实婚礼 400k 往返 `POS0/MOTN/MUT0/SGMT/SH0C` **逐位相同**、Σ 相对误差 `1.7e-7` |
| **4DGaussians**（CVPR'24） | `time_XXXXX.ply` 逐帧 | **L1** | `tools/4dgs/sequence_fit.py` | 合成 16 帧：motion `0.02%`、μt `0.02%`、σt `1.1%` |
| **4DGT / Instant4D** | 逐帧 PLY / ckpt | **L1** | 同上（逐帧 PLY 通用） | 与 4DGaussians 同一路径，只要点数与顺序一致 |
| **4DV.ai 私有 `.c.ply`** | chunk + 6×u32 | **L0** | `verify/decode_4dv_ply.py`（已解位段） | 位段真值校准 8 字段 ≤2.1e-4，10/10 |
| **Visionary / ONNX** | `gaussian_f16` + `color_sh` | **L0**（降级视图） | §6.2 | 容器→ONNX 生成，ONNX 是容器的一个视图 |
| **Spark / 3DGS 静态**（`.ply/.spz/.splat/.ksplat/.sog/.rad`） | 静态高斯 | **L0**（仅静态） | 单帧容器（无 `MOTN` 三元组） | 缺失时间通道时 `toMotionBin` 正确报错 |
| **TSOG v1**（`.tsog`，ZIP + WebP） | 4D 播放包 | **L1 导出**（有损量化分发） | `tools/4dgs/tsog_export.py`（§7.5） | 时间模型同构；官方 `validate-tsog.mjs` 两资产 **PASS**；婚礼 19.25→**8.11 MB**，σ 相对误差中位 `0.34%` |
| **Gracia `.mint`（rigel v4）** | 神经体渲染流 | **L2 不支持** | — | 不是高斯：`header + chunks` 交给 AI 体渲染解码器，无高斯参数可映射 |

> 注意「L0 降级视图」与「L0 直映」的区别：ONNX 那一路是**容器 → ONNX**（单向降级），
> 不能反过来从 ONNX 恢复完整容器——因为 clamp 会丢信息，见 §6.3。

### 7.2 与 `.ftgs.ply` v1 的字段映射

FreeTimeGS 在 README 里公开了可移植格式与求值公式，它和本规范的语义**同构**，
所以这是「各大平台兼容」成本最低、最不该走偏的一条路：

| 语义 | `.ftgs.ply` v1 | `.4dgs` | 变换 |
|---|---|---|---|
| 位置 | `x,y,z`（该点 `time` 处的位置） | `POS0` | 恒等 |
| 不透明度 | `opacity`（**logit**） | `OPAC`（线性，`[0,1]`） | `sigmoid` |
| 尺度 | `scale_0..2`（**log**） | `SCL0`（线性） | `exp` |
| 旋转 | `rot_0..3`（**wxyz**） | `QUAT`（**xyzw**） | 移位 + 归一化 |
| 球谐 | `f_dc_0..2` + `f_rest_*` | `SH0C` | 列序相同（§5.2），可整块拷贝 |
| 时间窗中心 | `time`（归一化 `0..1`） | `MUT0`（秒） | `× duration` |
| 时间窗半宽 | `log_duration`（归一化） | `SGMT`（秒） | `exp(·) × duration` |
| 速度 | `velocity_0..2`（每单位归一化时间） | `MOTN`（每秒） | `÷ duration` |

**求值公式必须逐点一致**（这是比字段比对更强的判据）：

```
FreeTimeGS : pos = xyz + velocity·(t − time)
              α  = max(sigmoid(opacity)·exp(−0.5((t−time)/exp(log_duration))²), 0.0001)
本规范     : pos = pos0 + motion·(t − μt)
              α  = OPAC·exp(−0.5((t−μt)/σt)²)          （不透明度下限由渲染器决定）
```

实测：把 `.ftgs.ply` 转成容器后，用容器公式重算 9 个时刻、2 万点，
与 FreeTimeGS 文档公式的差 `max|Δpos| = 1.5e-3`、`max|Δα| = 4.5e-3`（均在 f16/f32 量化量级内）。

> 两处刻意的**不照抄**：
> 1. `opacity_floor`（`0.0001`）是 FreeTimeGS 的**渲染策略**，本规范把它留在渲染器侧，
>    容器只存 `OPAC`；导入器把该值记进 `TLIN` 元数据，导出时可原样恢复。
> 2. `use_velocity=0` 表示「训练时关掉运动」，导入时 `MOTN` 全零——**而不是省略三元组**，
>    这样容器仍能区分「静态资产」与「关掉运动的动态资产」。

### 7.3 逐帧序列（变形场家族）的采样律

4DGaussians / 4DGT / Instant4D 输出的是逐帧采样，不存运动学。导入器用矩估计反解：

```
W_k     = max(α_k − floor, 0)
μt      = Σ W_k·t_k / Σ W_k                 (加权时间质心)
pos0    = Σ W_k·p_k / Σ W_k                 (即 t=μt 处位置)
motion  = Σ W_k(t_k−μt)(p_k−p̄) / Σ W_k(t_k−μt)²
σt²     = Σ W_k(t_k−μt)² / Σ W_k            (二阶中心矩)
```

选二阶矩而不是拟合对数曲线：若可见性真是高斯窗，二阶中心矩**恰好等于 σt²**——
是矩估计，无初值、无迭代、不会陷局部极小。

**采样律（实测，婚礼 400k，σT 中位 0.045 s / 时长 11 s）**：

| K（帧数） | 帧间隔 | 可见帧数中位 | 单帧可见占比 | σt 误差中位 | motion 误差 |
|---:|---:|---:|---:|---:|---:|
| 16 | 0.688 s | 1 | 30.1% | **31.7%** | **100%** |
| 32 | 0.344 s | 1 | 40.2% | 27.4% | 100% |
| 64 | 0.172 s | 2 | 32.9% | 17.9% | 0% |
| 128 | 0.086 s | 4 | 14.0% | 4.3% | 0% |
| 256 | 0.043 s | 7 | 2.0% | **1.4%** | 0% |

结论：**帧间隔必须 ≲ σt**，即 `K ≳ 4 × duration / σt`。16 帧看似「够密」，对 0.045 s 的
时间窗却是每 15 个窗才采一次——恢复出来的只是「某一帧闪现」，不是原来的生灭节奏。

> 这解释了为什么「逐帧导出再压成 4D 表示」在窄时间窗资产上必然掉质量：
> 不是算法不行，是**采样没有包含信息**。

### 7.4 可辨识性硬边界

| 参数 | 可辨识条件 | 违反后果 | 实现处置 |
|---|---|---|---|
| `motion` | ≥2 帧有可见权重 | 速度为 0，画面静止 | `fit_ok` 掩码，未达标置 0 |
| `μt` | 同上 | 偏差达帧间隔量级 | 随加权质心一起退化，报告 `visible_frames_median` |
| `σt` | **≥12 帧**（实测） | 退化为帧间隔的函数，与真值无关 | `MIN_FRAMES_FOR_SIGMA=12`，低于直接**拒绝** |
| 全部 | 帧点数与顺序一致 | 逐点错位 → 画面撕裂 | 点数不等即报错 |
| 原始时长 | 必须显式给出 | 归一化时间按 1 秒解释 → μt 全错 | `--duration` 必填；E2 阴性对照锁住 |

### 7.5 与 TSOG v1 的关系（母版 / 分发两层）

**事实**：FreeTimeGS 播放器目录下带一份 `docs/TSOG-SPEC.md`——TSOG **Version 1，
Specification release 1.0.0，2026-10-12**，由 OpsiClear-4DGS 独立维护（Apache-2.0），
带 MUST / MUST NOT / SHOULD 条款。它规定的是「Xiaomi Research version-4 Gaussian
encoding 的一个受支持子集 + 播放默认值 + 一条内嵌音轨」。这是目前**唯一一份有规范性
条款文本的 4D 高斯播放规范**。

**它的时间模型与本规范同构**（§6.3 continuous + §7 translation motion）：

```text
center  = lerp(mins[0], maxs[0], q/65535)      # 归一化 0..1
sigma   = lerp(mins[1], maxs[1], q/65535)      # 线性正标准差
opacity = baseAlpha * exp(-0.5 * (dt/sigma)^2)  # dt = t - center
pos     = position + velocity * (t - center)    # velocity 单位 = scene/归一化时间
```

逐项对应本容器：`center↔μt/D`、`sigma↔σt/D`、`baseAlpha↔OPAC`、`velocity↔MOTN·D`、
`position↔POS0`。**一个独立团队、用不同编码（ZIP + 无损 WebP + codebook 量化 + 16 位
双图）表达的，是同一个数学结构。** 这是本规范时间模型的外部佐证，比任何自测都有说服力。

**但两者不应互相取代**，因为取舍正好相反：

| | `.4dgs`（本规范） | TSOG v1 |
|---|---|---|
| 容器 | 单文件：32 B 头 + TOC + 64 B 对齐 section | ZIP：`meta.json` + 多张 WebP |
| 静态属性 | `POS0/COV6/OPAC` 存 **f32 原样**，零量化 | `scales`/`sh0` 走 **codebook（≤256 级）**、`means` 16 位、`quats` 8 位/分量 |
| 精度 | 无损（相对 GPU 精度） | **有损**（量化误差随 codebook 大小变化） |
| 体积 | 婚礼 400k = 19.25 MB | 更小（WebP 熵编码 + 量化） |
| 生态 | 无（本规范要靠参考实现推广） | 有（PlayCanvas / SuperSplat / FreeTimeGS player 系） |
| 用途 | **母版 / authoring / 验收基准** | **分发 / 播放** |

所以定位是两层，而不是二选一：

> **`.4dgs` 做母版，TSOG v1 做分发。** 母版必须无损、可复现、可做逐位判据；
> 分发格式必须小、有生态、可被第三方播放器直接打开。这与 `.spz` 之于 glTF 的关系同理。

**导出器已实现**：`tools/4dgs/tsog_export.py`（`.4dgs → .tsog`），
验收 `verify/check_tsog_export.py`。实现时踩到的五个坑（都已进代码注释）：

1. `alpha` 在 TSOG 里**已是线性**（`alpha = A/255`，明文「Do not apply a sigmoid」）。
   这与 `.ftgs.ply` 的 logit 语义**相反**，是本项目已知的第二处 opacity 表示分歧。
2. `quats` 顺序是 **w,x,y,z**，且用「省略绝对值最大分量 + 从 A 通道记录省略下标
   （252..255）」编码，缺失分量由 `sqrt(1-Σkept²)` 还原。
   ⚠️ **编码端必须先整体取反到「省略分量 ≥ 0」**——解码端的 `sqrt(max(0,…))` 天然只给
   非负值，省略分量为负的点会被翻成镜像旋转。这个小样本测不出来（对称协方差解出的
   四元数 `w=1`、`omitted=w` 恒为正），真实资产上 `Σ` 相对 Frobenius 直接 **0.66**。
3. 属性图**必须**是**无损 WebP（VP8L）**，禁止 `VP8`/`ALPH`/动画；`W*H >= count`，
   行主序、左上角起、忽略尾部填充。Pillow 必须 `lossless=True, exact=True`
   （否则低 alpha 时 RGB 可能被改动，而规范要求 `MUST recover raw R,G,B,A`）。
4. 坐标系是 **Y-up（X 右、Y 上、Z 后）**，与 4DV 原始数据一致。
   ⚠️ 导出时**不能**套用渲染侧的 `FIX_TABLE`（`diag(1,-1,1)`）——那是「渲染器看到的
   数据是倒的」的补偿，属于显示约定，不是资产属性。混用会让导出物整体上下翻转。
5. **codebook 的两条硬约束**（这条最花钱）：
   - **必须覆盖值域**：Lloyd 迭代的目标是最小化均方误差，会把中心往密集区收缩、丢掉
     稀疏端点。实测 SH DC 的 codebook 只覆盖到 `±1.55`，而真实值到 `±1.88`（极值偏色
     **17.7%**）。所以每次迭代后强制 `centers[0]=min`、`centers[-1]=max`。
   - **必须裁掉死中心**：分位初始化会造出大量空簇，收敛后原地不动。实测 `scales` 只有
     3 个唯一值时，256 项 codebook 里 **253 项没人用**，索引变成 `{0,85,171}` 这种稀疏
     集合——既白占 `meta.json` 体积，又让「索引越界」这类判据无法被触发。

**σ 的表达边界**（TSOG 无「恒活跃」概念，且要求 `σ` 为正）：

归一化时间下 `dt` 最大为 1，取 `σ = 4` 时最差门控 `exp(−0.5/16) = 0.969`，视觉上等价
常亮。凡 `σt <= 0`（容器契约的恒活跃）或 `σt/D >= 4` 的点，统一写成上限 `4`。
**不能用分位截断定上限**：`σ/D` 是双峰的（婚礼中位 `0.0041`、尾部到 `5454`），99.9 分位
会把上限拉到 `1e4` 量级，16 位线性量化的绝对精度变成 `0.18`，把 4.6 万个窄窗点直接压成 0
（实测 `σ` 相对误差中位 **94.8%**）。

**实测（`verify/check_tsog_export.py`，两个资产全绿）**：

| 项 | 婚礼 400k / 11 s | 火箭 800k / 34 s |
|---|---|---|
| 官方 `validate-tsog.mjs --require-profile` | **PASS**（`level=container`） | **PASS** |
| 体积 | **8.11 MB**（母版 19.25 MB → 42%） | **11.35 MB** |
| 位置（signed-log 16 位） | `0.0008%` 场景对角线 | `0.0006%` |
| 尺度（codebook 253 / 245 级） | 中位 `0.48%` / p95 `5.97%` | 中位 `0.52%` / p95 `7.71%` |
| 协方差 Σ（旋转不变） | `6.19e-3` | `5.33e-3` |
| 不透明度（A/255） | `max|Δα| = 1.57e-3` | `2.97e-8` |
| SH DC（codebook 250 / 256 级） | 中位 `0.13%` / max `1.38%` | 中位 — / max — |
| 时间中心 | `max|Δt| = 7.2e-5 s` | — |
| 时间窗 σ（16 位线性） | 中位 `0.34%` / p95 `1.82%` | 中位 `0.28%` / p95 `6.30%` |
| 恒活跃点 | 44,984（11.25%）· 最差门控 `0.9658` | 218,110（27.26%）· 最差门控 `0.9551` |
| 求值一致性（9 时刻） | 位置 `0.008%` · α p99.9 `4.1e-3` | 位置 `0.0006%` · α p99.9 `1.0e-2` |

> 方法论：**先查清「已经有人定了什么」，再决定自己定什么。** 上一版把「4DGS 无标准」
> 写成了前提；事实是「无 ISO/MPEG 级标准，但已有社区规范性文本（TSOG v1）在用同一
> 时间模型」。这个事实不推翻容器设计，但**改变它的定位**——从「唯一格式」变成「母版层」。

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
| F | `.ftgs.ply` v1 直映后**求值公式**与源公式逐点一致 | `max\|Δpos\|=1.5e-3`、`max\|Δα\|=4.5e-3` | — |
| G | 真实资产 `.4dgs → .ftgs.ply → .4dgs` 往返 | `POS0/MOTN/MUT0/SGMT/SH0C` 逐位相同、Σ `1.7e-7`、motion.bin 逐字节 | — |
| H | 逐帧序列拟合（合成 16 帧） | motion `0.02%` / μt `0.02%` / σt `1.1%` / pos0 `0.003%` | — |
| **I** | **跨引擎读通**：FreeTimeGS 官方 `readFTGS()` 读我们导出的 `.ftgs.ply`（`verify/check_ftgs_official_player.mjs`） | 119 万点两资产全通过：位置逐位相同、速度 `0` 误差、Σ Frobenius `2.8e-7`、α `1.0e-6`、**时间窗被钳 `0%`**、求值 `max\|Δα\|=1.27e-5` | 位置 `0` 误差、Σ `8.8e-8`、时间窗 `0%`、`max\|Δα\|=8.65e-6` |
| **I′** | 恒活跃哨兵往返（`σt=0` / 真实窄窗 / 烘焙哨兵 `6e4` 三类混合，1200 点） | `SGMT` **逐字节相同**（三类值全部还原） | — |
| **I″** | 官方解析器读回后 `α` 的**画面级**保真 | 修复前 `max\|Δα\|=0.997` → 修复后 `1.27e-5`（降 4.8 万倍） | `0.982` → `8.65e-6` |
| **J** | **TSOG v1 导出**：官方 `validate-tsog.mjs --require-profile` 通过（`verify/check_tsog_export.py` T1） | PASS · `level=container` · `profile 1` | PASS |
| **J′** | TSOG 数值层：按规范公式解码后与容器比（T2–T10） | 位置 `0.0008%` · Σ `6.19e-3` · α `1.57e-3` · σ中位 `0.34%` · 求值位置 `0.008%` | 位置 `0.0006%` · Σ `5.33e-3` · α `2.97e-8` · σ中位 `0.28%` |
| **K** | **品牌水印写入与往返**：`BRND` 存在、flags bit7 置位、指纹与 `bind` 往返正确 | ✔ 载荷 104 B · 体积开销 `+171 B` | 同 |
| **K′** | 水印**零渲染影响**：带/不带 `BRND` 的容器，逐 section 内容与 `motion.bin` 逐字节相同 | ✔ 全 section 逐位相同 | 同 |
| **K″** | `bind` 的**跨语言口径**：Python 与 TS 各自独立算出的 `bind` 逐字相同 | ✔ 两侧同为 `1545697d` | 同 |
| **L** | **分发面同源**：容器 / TS 解码器 / 协议能力集 / SDK 构建产物四处指纹逐字相同（`verify/check_brand_watermark.py` A1/A7/F1–F3） | ✔ 四处一致 · SDK 导出 `BRAND_ID` | 同 |
| **L′** | `.ftgs.ply` 头注释带同一枚指纹；无品牌容器导出时**不编造**该注释 | ✔ F4/F5 | — |

> 判据 I 与前八条的区别：**它是唯一一条「另一端不是我们写的代码」的判据**。
> A–H 全部可以通过「两端同源、共同误解同一个字段」而假绿——第 6.4 节的缺陷就是这样
> 躲过了 A2 闭环。
>
> K″/L 同理是「跨实现」判据：`bind` 只有两种独立实现算得出同一个值，才说明算法被规范
> 钉死了，而不是被某份代码「碰巧」算对。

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
| E8 | 逐帧序列**帧序打乱** | 拟合结果必须显著变差 | ✔ σt `367.8%` / motion `97.4%` |
| E9 | 序列**时长单位误用**（4 s 传成 1 s） | μt 必须整体偏移 | ✔ 中位偏差 `1.495 s` |
| E10 | `.ftgs.ply` 的 `time_units` 改成 `seconds` | 未定义取值 | ✔ 拒绝 |
| E11 | `opacity` 列填线性值（导致二次 sigmoid） | 不透明度必须对不上 | ✔ `max\|Δ\|=0.237` |
| E12 | **把 header 的 `min_duration` 改回 `0.02`**（即修复前的写法，文件本身仍合法） | 官方解析器必须复现「时间窗被钳」+「α 画面级失真」 | ✔ 被钳 `79.6%`（婚礼）/ `48.3%`（火箭）· `max\|Δα\|=0.997` / `0.982` |
| E13 | `σt=0` 写成 `log(1e-8)`（即修复前的写法） | 恒活跃点必须退化成「只在 μt 瞬间可见」 | ✔ 1200 点样本中 100 个恒活跃点全灭 |
| E14 | `.tsog` 的 `meta.count` 改成「超过像素总数」 | 官方必须拒绝 | ✔ `mismatched or insufficient pixels` |
| E15 | `scales.codebook` 删掉末项（索引越界） | 本地解码必须拒绝 | ✔ `scales 索引越界：max=252 >= codebook 252` |
| E16 | `timeline.mins[1] = 0` | 官方必须拒绝（σ 必须为正） | ✔ `temporal scales must be positive standard deviations` |
| E17 | `quats` 的 A 通道改成 250（官方不查像素） | 本地解码必须拒绝 | ✔ `A 通道必须为 252..255` |
| E18 | 删掉 `scales.webp` | 官方必须拒绝（条目缺失） | ✔ `missing 'scales.webp'` |
| E19 | **内容改动后沿用旧 `bind`**（改资产没重算水印） | 绑定必须失配 | ✔ 文件内 `1545697d` ≠ 实算 `2a72445e` |
| E20 | **把 A 的 `BRND` 贴到 B**（水印移植） | 绑定必须失配 | ✔ 失配 |
| E21 | `brand` 写成**大写** / 长度 31 | 载荷被判形式非法（`brand=null`），但**解码不崩** | ✔ `形式非法` · 未抛异常 |
| E22 | `fourcc` 改 `ZZZZ`（未登记、不在白名单） | **仍然硬拒**——白名单是闭集，不能把 R5 放宽 | ✔ 拒绝 |
| E23 | `bind` 计算时**不排除 `BRND` 自身**（自引用） | 算出的值必须与校验端口径不同 | ✔ `619a3c9a` ≠ `1545697d` |
| E24 | flags 置 `HAS_BRAND` 但**没有** `BRND` section | 只报告，不抛（水印不阻止播放） | ✔ `缺少 BRND section` |
| E25 | 直接往 `encode(sections=...)` 里塞 `BRND`（绕过 `bind` 计算） | 必须报错 | ✔ 拒绝 |
| E26 | 无 `BRND` 的旧工件（本轮之前的 `rocket-hq` / `wedding-rt`） | 必须仍能解码 | ✔ 8 sections 正常 |

> E12 的特别之处：**它必须让文件保持「合法」**（E0 断言变异文件仍被官方解析器接受）。
> 否则「判据变红」可能只是因为文件被弄坏了，而不是因为缺陷被复现——那是无效的阴性对照。

> E6/E7 是「只查一个方向」的经典漏洞；E8–E11 是「数值全合法但语义错」的一类——
> 这类错误**格式校验永远发现不了**，只能靠阴性对照把它们钉住。

### 8.3 复现

```bash
# 打包 + 正向判据 + 阴性对照
.venv/Scripts/python.exe verify/check_4dgs_container.py \
  --onnx 4dgs-viewer/public/models/native4d-wedding.onnx \
  --motion 4dgs-viewer/public/models/native4d-wedding.motion.bin

# 双实现对照（依赖上一步产出的 container-summary.json）
node verify/check_4dgs_ts.mjs

# 平台导入：.ftgs.ply 直映 + 逐帧序列拟合 + 帧数扫描 + 4 项阴性对照
.venv/Scripts/python.exe verify/check_platform_import.py

# 跨引擎读通：用 FreeTimeGS 官方解析器读我们的产物（判据 I / I′ / I″ + E12 / E13）
#   先导出待测文件
.venv/Scripts/python.exe tools/4dgs/ftgs_ply.py export \
  verify/out/native4d-wedding.4dgs -o verify/out/platform/wedding.ftgs.ply
#   再跑（含把 min_duration 改回 0.02 的阴性对照）
node verify/check_ftgs_official_player.mjs --duration 11

# 火箭 800k（第二个资产，σ 分布不同：被钳比例 48.3% 而非 79.6%）
.venv/Scripts/python.exe tools/4dgs/ftgs_ply.py export \
  verify/out/rocket-hq.4dgs -o verify/out/platform/rocket.ftgs.ply
node verify/check_ftgs_official_player.mjs \
  --4dgs verify/out/rocket-hq.4dgs --ftgs verify/out/platform/rocket.ftgs.ply --duration 34

# TSOG v1 导出 + 官方 CLI 校验 + 规范公式数值比对 + 5 项阴性对照
.venv/Scripts/python.exe tools/4dgs/tsog_export.py export \
  verify/out/native4d-wedding.4dgs -o verify/out/tsog/wedding.tsog --duration 11
.venv/Scripts/python.exe verify/check_tsog_export.py \
  --4dgs verify/out/native4d-wedding.4dgs \
  --tsog verify/out/tsog/wedding.tsog --duration 11

# 品牌水印：写入/往返/确定性/零渲染影响 + 跨实现 bind 对比 + 8 项阴性对照
#   （末三条 SKIP 掉 SDK 与 .ftgs.ply 面时需要先 npm run build:sdk）
.venv/Scripts/python.exe verify/check_brand_watermark.py

# 单条溯源查询（给流水线用；--expect 不符则退出码 1）
.venv/Scripts/python.exe tools/4dgs/4dgs_ref.py brand verify/out/native4d-wedding.4dgs --json
.venv/Scripts/python.exe tools/4dgs/4dgs_ref.py brand verify/out/native4d-wedding.4dgs \
  --expect d642a93e514ebf10b22d8d920cbc934d
```

---

## 9. 合规声明

| 项 | 声明 |
|---|---|
| 本规范文本 | 随项目以 **Apache-2.0** 提供，欢迎实现与提案 |
| 参考实现 | 纯自研，**未复制**任何 AGPL / CC BY-NC 代码 |
| FreeTimeGS | **只引用论文定义的数学式 (1)~(4)**，不 vendor 代码。`vendors/FreeTimeGS` 仅供参阅，`4dgs-viewer/src` 零引用 |
| FreeTimeGS `.ftgs.ply` v1 | 仅依据其 README **公开的字段表与公式**独立实现读写器（`tools/4dgs/ftgs_ply.py`，含自研 binary PLY 编解码），**未复制任何上游代码**。文件格式属事实性接口，不受 AGPL 代码许可约束 |
| 4DGT | CC BY-NC 4.0，禁商用，同样零引用 |
| TSOG v1 | 仅阅读其**公开发布的规范文本**（`vendors/FreeTimeGS/player/docs/TSOG-SPEC.md`）以确认语义同构与字段规则，**未复制任何实现代码**；导出器按规范公式从零实现，验收时**调用**其官方 CLI（Apache-2.0）作为第三方判据。该规范自身声明基于 **Xiaomi Research** 的 v4 Gaussian encoding，本仓库不分发任何 Xiaomi 代码或资产 |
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
| Q8 | `SPZ4` 能否由静态前缀自动生成 | 未开始 | 用 Spark 的 SPZ 写入器把 `POS0/OPAC/SCL0/QUAT/SH0C` 导出成 `.spz`，让 3D 生态直接读同一资产的静态视图 |
| Q9 | 序列拟合的采样律是否升为规范条款 | 只在 §7.3 记录实测 | 建议 import 时**自动校验** `duration/(K-1) ≤ 2×σt_median`，不满足则告警 |
| Q10 | `.ftgs.ply` 的 `SHAM` 对应物 | FreeTimeGS 无此概念 | 导出到 `.ftgs.ply` 时丢弃（属非规范扩展），需在文档显式声明有损 |
| Q11 | **TSOG v1 导出器**（`.4dgs → .tsog`） | **已实现**，两资产过官方校验（§7.5） | 剩余：`shN`（band 1–3 的 centroids + labels 两张图 + palette）尚未实现，当前对 `SH0C > 3 列`的资产**显式拒绝**而不是静默丢色 |
| Q12 | `.ftgs.ply` 的 `min_duration` 是否要写进「平台雷达」 | 已修（写真实下限） | 建议在 `import` 侧反向校验：若 `min_duration < σt/D 的最小值`，说明文件被写过小值，可能来自别的工具，应告警 |
| Q13 | 多套 opacity 表示并存 | `OPAC` 线性 / `.ftgs.ply` logit / **TSOG `A/255` 线性（禁止 sigmoid）** | 已在 §7.2 / §7.5 分别标注；建议后续单独抽一张「表示对照表」 |

---

## 附：与 `.4dv` 目录束的关系

项目早期方案（`docs/技术方案-v1.0.md` §7）设计过 `.4dv` **目录束**（多文件、带索引），面向「视频序列 + 后置桥接」。本 `.4dgs` 是其**单文件、高斯原生**的演进形态：

| | `.4dv` 目录束 | `.4dgs` 单文件 |
|---|---|---|
| 单位 | 目录 + 多资产 | 单文件 |
| 内容 | 视频序列 / 编解码参数 | 高斯属性 + 时间通道 |
| 传输 | 需多请求 + 清单 | 一次 HTTP Range |
| 状态 | 历史方案，保留文档 | **本规范取代其作为 4D 高斯资产的交付格式** |
