# 4DGS 真实资产解码、跨引擎转码与能力矩阵 — v2.0

> 2026-11-15 通宵迭代。承接 `真实4DGS资产本地化-4DV与Gracia-v1.0.md` 与
> `4DGS渲染引擎与4DV.ai原理-v1.0.md`。
> **本轮核心结论：4DV 的 `.c.ply` 私有 4DGS 格式已被完整逆向，并用原厂 WASM 解码真值逐点校准；
> 真实重建资产已转码进项目自有渲染引擎（`4dgs-viewer`），60 FPS 出画面。**

---

## 0. 结论摘要

| 项 | 上一轮 (v1.0) | 本轮 (v2.0) |
|---|---|---|
| 真实资产 | 只能靠**镜像原厂播放器**看 | 已**解码成标准高斯参数**，接进自有 WebGPU 引擎 |
| 格式掌握 | 只知道「6 个 packed uint32」 | **6 个字段位布局全部确定**，10/10 真值校准通过 |
| 证据 | 网络请求 + 截图 | 原厂 WGSL 源码 + **原厂 WASM 解码数组逐点比对** |
| 时间轴 | 依赖原厂时间树 / `.mint` 流 | 自有 ONNX 图内 `pos(t)` + `w(t)` 演化 |
| 验收 | 「画面出来了」 | **含阴性对照的自动化判据**（改错位段必须变红） |

一句话：**「能看」升级成「懂了、能改、能用自己的引擎跑」**。

---

## 1. 四套实现能力矩阵（横向拉平）

| 能力 | `4dv-local` :3002 | `gracia-local` :3003 | `4dgs-viewer` :3001 | `Player.tsx` 抽象 |
|---|---|---|---|---|
| 渲染代码归属 | 原厂 viewer（镜像） | 原厂 SDK（镜像） | **自有**（Visionary 核心 + 自写 boot/转码器） | 项目自身 |
| 资产 | 4DV `.c.ply` 9 段 191 MiB | Gracia `.mint` 16 片 187 MiB | **4DV 解码转码 ONNX 51 MB** + 程序化 11 MB | 24 路视频矩阵（占位） |
| 资产是否真实重建 | ✅ | ✅ | ✅（120k/1.26M 采样） | ❌ |
| 完全离线 | ✅ 外部请求 0 | ✅ 外部请求 0 | ✅ 外部请求 0 | — |
| 视角轴（真 3D） | ✅ 拖拽改投影 | ✅ | ✅ | 计划中 |
| 时间轴 | ✅ 5s 窗换段 + temporalTree | ✅ chunk 预取 | ✅ ONNX 每帧推理 `pos/w` | ✅ 视频时间轴 |
| 4D 语义位置 | 资产 `packed_motion/time` | `.mint` 容器 | **ONNX 图内复刻** | 视频帧 |
| 浏览器推理 | 无（WASM 解码） | 无（WASM 解码） | **有（ORT WebGPU EP）** | 无 |
| 自有时间窗可调 | ❌ | ❌ | ✅ 严格版 / 观赏版切换 | — |
| 中文 UI | ❌（原厂英文） | ❌（原厂英文） | ✅ | ✅ |
| 注册为 Player 渲染源 | ❌ 仅 `<a>` | ❌ 仅 `<a>` | ❌ 仅 `<a>` | — |
| 许可 | 第三方，仅本机验证 | 第三方，仅本机验证 | 自有代码 + 第三方资产 | 自有 |

### 「能力已备、接线未接」条目（本轮审计重点）

| # | 证据 | 问题 | 处理 |
|---|---|---|---|
| A1 | `frontend/src/pages/Player.tsx:11-14, 585-603`（v0.7.0 时） | 三个 URL 只定义为常量并渲染成 `<a href>`，**没有注册进 `(view,time)` 渲染源枚举**；`MATRIX_URLS` 仍是唯一真实驱动源 | ✅ **v0.8.0 已修**，见 `docs/4DGS渲染源接线与宿主桥接-v2.1.md` |
| A2 | `verify/probe-final-clean.cjs:5`（旧版） | 4DV 用例 `click:false`，清洁度检查只覆盖 2D 预览视频层，`consoleErrors=0` 是**假绿** | ✅ 本轮已修，改为 `locator('text=Interact').click()` 并延长等待 |
| A3 | `4dgs-viewer/src/web4d-boot.ts`（旧版） | `MODEL_URL` 写死单一合成资产，真实资产无法进入 | ✅ 已修，`ASSETS` 三项 + URL `?model=` 切换 |
| A4 | `module.py:282/332/368` | 台账三条已登记，但前端无对应数据源接线 | ✅ **v0.8.0 已修**：`RENDER_SOURCES` 注册表 + `gs-render-source` 台账项 |
| A5 | `gracia-local/serve.cjs:37-42` | `/chunks` 过滤掉不存在的 index 后返回**变长数组**，若 SDK 按位置映射会错位；实测 16 片全 200、`0:20/0:25` 正常，判据覆盖 | **P2 观察**，不擅自改第三方协议 |

> 审计纪律：以上每条均回读源码确认行号，未采用并行子代理的转述结论。

---

## 2. 4DV `.c.ply` 完整格式规范（原厂真值校准）

### 2.1 文件结构

```
header (946~947 B, ASCII)
element chunk  <Nc> : 28 × float32
element vertex <Nv> : 6 × uint32
binary_little_endian，无额外 padding
```

字节级校验（`02.c.ply`）：`946 + 1672×112 + 427969×24 = 10,459,466 = 文件实际大小` ✅
**每 256 个 splat 一个 chunk**：`1672 × 256 = 427,968 ≈ 427,969` ✅

### 2.2 chunk 的 28 个 float

| 索引 | 含义 | 索引 | 含义 |
|---|---|---|---|
| 0:3 / 3:6 | min / max **xyz** | 6:9 / 9:12 | min / max **log-scale** |
| 12:15 / 15:18 | min / max **RGB**（compressed-PLY 路径为最终颜色） | 18:21 / 21:24 | min / max **motion** |
| 24 / 25 | min / max **log-σT** | 26 / 27 | min / max **muT** |

原厂 WGSL 注释逐字对应（`verify/4dv-wgsl-extract.txt`，源自 `viewer/js/Be5bLcal.js @1935081`）：
```
chunkDataA = (min_x,min_y,min_z,max_x)
chunkDataB = (max_y,max_z,min_scale_x,min_scale_y)
chunkDataC = (min_scale_z,max_scale_x,max_scale_y,max_scale_z)
chunkDataD = (min_r,min_g,min_b,max_r)
chunkDataE = (max_g,max_b,unused,unused)
packedData = (position, rotation, scale, color) 各 1 × u32
```

### 2.3 6 个 packed uint32 的位布局（**全部经真值校准**）

| 字段 | 位布局 | 还原公式 |
|---|---|---|
| `packed_position` | `bits[31:21]`=11b x、`[20:11]`=10b y、`[10:0]`=11b z（`unpack111011`） | `pos = mix(min_xyz, max_xyz, q)` |
| `packed_rotation` | `bits[31:30]`=2b mode、`[29:20]`/`[19:10]`/`[9:0]`=3×10b（`unpackRotation`） | smallest-three 四元数；`m=√(1−a²−b²−c²)` 按 mode 插入；`(q ≡ −q)` 渲染等价 |
| `packed_scale` | 同 `unpack111011` | `scale = exp(mix(min_scale, max_scale, q))` |
| `packed_color` | `unpack8888`：4×8b RGBA | `rgb = mix(min_rgb, max_rgb, q.rgb)`；`opacity = q.a` |
| `packed_motion` | 同 `unpack111011` | `motion = mix(min_motion, max_motion, q)` |
| `packed_time` | `bits[10:0]`=0 保留；`[20:11]`=10b muT；`[31:21]`=11b log-σT | `muT = mix(min_t,max_t,q10)`；`σT = exp(mix(min_ts,max_ts,q11))` |

关键常量（原厂 WGSL，逐字）：
```wgsl
fn unpack111011(bits: u32) -> vec3f {
    return (vec3f((vec3<u32>(bits) >> vec3<u32>(21u, 11u, 0u))
           & vec3<u32>(0x7ffu, 0x3ffu, 0x7ffu))) / vec3f(2047.0, 1023.0, 2047.0); }
fn unpackRotation(bits: u32) -> vec4f {   // norm_const = 1/(√2·0.5) = √2
    let a = (f32((bits >> 20u) & 0x3ffu) / 1023.0 - 0.5) * norm_const; ... 
    let m = sqrt(1.0 - (a*a + b*b + c*c));  let mode = bits >> 30u; ... }
fn readColor(...) -> vec4f {
    let r = unpack8888(packedData.w);
    return vec4f(mix(chunkDataD.xyz, vec3f(chunkDataD.w, chunkDataE.xy), r.rgb), r.w); }
fn getScale() -> vec3f {
    return exp(mix(vec3f(chunkDataB.zw, chunkDataC.x), chunkDataC.yzw,
                   unpack111011(packedData.z))); }
```

### 2.4 4D 时间语义（原厂 WGSL）

```wgsl
fn readCenter4D(source, time) -> vec3f {
    let muT = lifecycles[source.id].x;
    let movingSpeed = motions[source.id].xyz;
    return positions[source.id].xyz + movingSpeed * (time - muT); }
fn computeMarginalT(time, muT, sigmaT) -> f32 {
    let sigma2 = sigmaT * sigmaT;
    return exp(-0.5 * ((time - muT) * (time - muT) / sigma2)); }
```

> **重要认知**：4DV 的「第 4 维」不是靠单个 splat 连续位移，而是
> **「分段 PLY + temporalTree 时间树」按 5 秒窗口换一整批 splat**；
> 分片内的 `motion` 只是短时微调。这是自有引擎单分片转码必须做参数适配的根因。

### 2.5 原厂 WASM 解码器（可直接复用，不必再逆向）

`viewer/assets/compressed_ply_bg-_WkIMGpi.wasm` 导出：
`compressedplyreader_new / setInfo / setPresetTransform / setFilter /
parseVertexData / parseVertexDataF32 / parseSHData / ...LifecycleDownsample`。
glue 类 `Ht` 位于 `viewer/js/Be5bLcal.js @864212`；解码主函数 `Gc` 运行在 **blob module worker** 中。
`verify/probe-4dv-truth.cjs` 用 Playwright `page.route` 注入一行 hook（**不改磁盘文件**），
在 worker 里抓到 6 个解码后数组用于校准。

---

## 3. 真值校准与阴性对照（验收判据）

`verify/verify_decode_truth.py`，样本 1500 点，`dataPosition.length / verts = 3.0000`：

| 字段 | median_rel_err | 判定 |
|---|---|---|
| position (xyz) | 0.0000000 | PASS |
| rotation (xyz, ±q) | 0.0000001 | PASS |
| scale (f16) | 0.0002084 | PASS |
| color RGB (f16) | 0.0001141 | PASS |
| opacity (f16) | 0.0001560 | PASS |
| motion (xyz) | 0.0000014 | PASS |
| muT | 0.0000000 | PASS |
| σT = exp(log-σT) | 0.0000002 | PASS |

**阴性对照（改回旧写法必须变红）**：
- 位段改成错误的 11/11/10 → 误差 `0.34175`（判据 >0.05）PASS
- muT 位移从 11 改回 12（本项目早期错误写法）→ 误差 `0.51407` PASS

`RESULT: 10/10 ALL GREEN`

> 过程中曾设计过两个**恒真判据**（「位置落在 chunk AABB 内」「四元数单位率」——
> 任何位段 + 对应除数都满足、任何 sqrt 补分量都是单位四元数），它们无法锁住问题，
> 已废弃，改用真值逐点比对。这是本轮方法论上最值得记住的一条。

---

## 4. 跨引擎转码契约

`verify/make_real4dgs_onnx.py` 把 `.npz` 转成 Visionary「Gaussian Generator」契约：

```
输入  time          float32[1]       0..1 → t = T_START + time·T_SPAN (0..8 s)
输出  gaussian_f16  float16[N,10]    [px,py,pz,opacity, m00,m01,m02,m11,m12,m22]
      color_sh      float16[N,48]    前 3 项 = SH DC
      num_points    int32[1]
```

ONNX 图内演化（全部浏览器 WebGPU EP 推理，无需 Python）：
```
dt       = t - muT
dt_clip  = Clip(dt, -0.2, 0.2)             # 复刻原厂「活跃子段」约束
pos(t)   = pos0 + motion · dt_clip
opacity  = op0 · exp(-0.5 · dt² / σ²),  σ² = σT²
color    = (rgb - 0.5) / SH_C0             # 4DV 给的是最终 RGB，Visionary 要 SH DC
```

已验证算子：`Mul/Add/Sub/Reshape/Clip/Exp/Sin/Concat/Cast` 在 ORT WebGPU EP 全部可用。

### 转码参数（可复现）

| 参数 | 值 | 理由 |
|---|---|---|
| `--n` | 120000 | 从 1,262,934 点采样，60 FPS 上限 |
| `--focus 4` | IQR×4 聚焦人物主体 | 全场景归一化会把人物压成中央一小团 |
| `--max-scale 0.05` | 过滤 2.86% 超大 splat | 其 cov 对角线达 2.81，会产生巨大拉伸条纹 |
| `--dt-clamp 0.2` | 位移钳制 | 单分片无时间树，`motion·dt` 会让点飞到 ±14 |
| `--sigma-clamp 2` | 观赏版 σ² 下界 | 严格 σT² 双峰（中位 0.05 / p95 7884）只剩 20% 可见 |
| `--opacity-gain 1.5` | 观赏版增益 | 补偿降采样造成的过淡 |

**严格版**（`real4dgs-wedding-strict.onnx`）保留 `sigma_clamp=0 / gain=1.0`，供对照。

---

## 5. 四轮画质修复的迭代日志（每轮：回审 → 看图 → 根因 → 修复 → 复验）

| 轮 | 截图 | 症状 | 根因（证据） | 修复 |
|---|---|---|---|---|
| 1 | `real4dgs-real-t0.png` | 黑色玻璃状巨大条纹 + 全灰白粒子云 | ① `color_sh` 直接填 4DV 最终 RGB，被 `0.5+x·0.282` 压成 0.64~0.78 灰区间；② 2.86% 点 `scale>0.05`，cov 最大 2.81 | 颜色反算 SH DC；过滤大尺度 splat |
| 2 | `real4dgs-real2-t05.png` | 条纹消失、有蓝/肤色，但仍是稀疏粒子云 | 人物只占全场景 bbox 的 ~1/9：IQR 0.66×0.47×0.44，而 p1–p99 跨度 5.88 | 改按中位数 + IQR×4 聚焦归一化 |
| 3 | CPU 校验 `pos_bbox=±14` | 点飞出画面 | 放宽时间窗后 `motion·(t−muT)` 无约束（原厂靠时间树/活跃子段） | 位移用 `Clip(dt,±0.2)`，透明度仍用真实 dt |
| 4 | `real4dgs-real3-t05.png` | 双人轮廓可辨但偏淡 | 120k/1.26M 采样，opacity 中位偏低 | N→120000 + `opacity_gain 1.5` |
| **终** | `real4dgs-real4-t05.png` | **双人主体（肤色/白纱/头纱）可辨，60 FPS** | — | 定版 |

> 每轮都必须 `ViewImage` 看图；只读日志/代码能证明「逻辑通」，证明不了「画面是什么样」。

---

## 6. 已知边界（诚实声明）

1. **自有引擎版本不等于原厂画质**：原厂用 961,750 有效点 + 完整 SH + 分段/时间树；
   本转码是 120,000 点采样 + SH0 + 单分片 + 参数适配。能证明「真实资产进了自有引擎」，
   **不能**宣称画质对齐 4DV.ai。
2. **观赏版做了 3 处参数适配**（σ² 下界、dt 钳制、opacity 增益），严格版保留原厂参数供对照。
   这些是为「单分片连续播放」的工程适配，不是格式还原。
3. **资产与前端版权归 4DV.ai / Gracia**，仅本机技术验证，不得商用、再分发或提交公开仓库；
   三个服务只绑 `127.0.0.1`；`4dv-local/`、`gracia-local/` 均有 `.gitignore` 排除第三方资产。
4. **程序化合成 ONNX ≠ 真实重建资产**，两者不可混用。
5. `gracia-local` 的 `.mint` 仍是私有容器，本轮未做格式逆向（4DV 的 PLY 更开放，优先攻坚）。

---

## 7. P0 / P1 / P2 与验收判据

### P0 —— ✅ 已于 v0.8.0 关闭，详见 `docs/4DGS渲染源接线与宿主桥接-v2.1.md`
- ~~把 4DGS 注册成 `Player.tsx` 第三种 `(view,time)` 渲染源，替换 `<a href>` 跳转~~
- 落地：`RENDER_SOURCES` 注册表 + `gs` 模式 + 主画布内嵌 iframe + `postMessage` 双轴驱动。
- 验收：9 项运行时判据全绿；阴性对照（注释掉注册表 gs 项）按钮消失 / iframe 不挂载 /
  主画布回落程序化渲染，恢复 gs 项后该探针变红（退出码 1）。

### P1（v0.8.0 更新）
- ✅ 真实资产解码 / 真值校准 / 自有引擎出画面
- ✅ 把 `4dgs-viewer` 的相机/时间轴参数通过 `postMessage` 暴露给宿主页面（v2.1 §3）
- ⬜ 把 120k 采样升级为「按时间窗分片 + 按需预取」，逼近原厂 96 万点画质
  （可复用 v2.1 的 frame 通道下发时间窗索引）

### P2
- ⬜ `gracia-local/serve.cjs:37-42` 变长 `/chunks` 数组的索引对齐验证（加一条按 index 配对的运行时探针）
- ⬜ 抽取 `make_4dgs_onnx.py` 与 `make_real4dgs_onnx.py` 的公共契约常量
- ⬜ CloudGPU 跑 FreeTimeGS 自产可商用资产

---

## 8. 复现命令

```bash
P=.venv/Scripts/python.exe; W=verify
F=4dv-local/4dgs/demo/wedding/100w+sh0_v2/00.c.ply

# 1) 解码（格式规范见 §2）
$P $W/decode_4dv_ply.py $F --out $W/real4dgs-wedding-full.npz

# 2) 真值校准（需先跑 probe-4dv-truth.cjs 生成 truth json）
node $W/probe-4dv-truth.cjs wedding
$P $W/verify_decode_truth.py            # 期望 10/10 ALL GREEN

# 3) 转码成自有引擎资产
$P $W/make_real4dgs_onnx.py --npz $W/real4dgs-wedding-full.npz \
   --out 4dgs-viewer/public/models/real4dgs-wedding.onnx \
   --n 120000 --span 8 --sigma-clamp 2 --max-scale 0.05 --focus 4 \
   --dt-clamp 0.2 --opacity-gain 1.5

# 4) 启动与验收
node 4dgs-viewer/node_modules/vite/bin/vite.js --host 127.0.0.1 --port 3001
node $W/probe-real4dgs.cjs real final       # 截图 + console/外部请求检查
node $W/probe-final-clean.cjs               # 四个播放器清洁度（含 Interact 真路径）
```

浏览器入口：
- `http://127.0.0.1:3001/?model=real` — 自有引擎 · 4DV 真实婚礼人物
- `http://127.0.0.1:3001/?model=strict` — 同上，原厂严格时间窗
- `http://127.0.0.1:3001/` — 程序化合成（对照）
- `http://127.0.0.1:3002/viewer/wedding?nowheel&lang=en&showdemo=4dv` — 原厂 4DV（**须点 Interact**）
- `http://127.0.0.1:3003/` — 原厂 Gracia 红裙模特

---

## 9. 本轮文件清单

| 文件 | 作用 |
|---|---|
| `verify/decode_4dv_ply.py` | 4DV `.c.ply` → 标准 3DGS + 4D 属性解码器 |
| `verify/probe-4dv-truth.cjs` | 浏览器运行时抓原厂 WASM 解码真值（route 注入，不改磁盘） |
| `verify/verify_decode_truth.py` | 8 字段真值校准 + 2 条阴性对照 |
| `verify/analyze_4dv_ply.py` / `probe_layout.py` | 格式探索与位分布统计（保留作过程证据） |
| `verify/4dv-wgsl-extract.txt` | 从原厂 JS 抽出的 WGSL 解码规范原文 |
| `verify/make_real4dgs_onnx.py` | 真实资产 → Visionary Gaussian Generator ONNX |
| `verify/probe-real4dgs.cjs` | 自有引擎出画面验收探针 |
| `4dgs-viewer/public/models/real4dgs-wedding*.onnx` | 转码产物（观赏版 / 严格版，51 MB） |
| `4dgs-viewer/src/web4d-boot.ts` / `index.html` | 资产切换 UI 与 URL 参数 |
| `verify/probe-final-clean.cjs` | 修掉 4DV「假绿」，扩到四个播放器 |
| `docs/4DGS真实资产转码与能力矩阵-v2.0.md` | 本文档 |

---

## 10. 多段 4DV 案例：本段窗口 + 分段流式（2026-11-29 落地）

**现象**：cat / timtalk 等 10 段案例在全片时间轴上播到后段就「掉头/只剩噪点」，
草席/窗帘出现长条拖影。根因不是资产损坏，而是**时间轴与数据覆盖不一致**。

**定因（实测）**：
1. `timeOption` 是「起始秒,时长」成对（cat = 10×5s = 50s），每段 `.c.ply` 的 μT 是**段内局部时间**；
   仓库里只有第 1 段，却按 56.5s 播放 → 5s 之后全是 `motion×(t-μT)` 外推。
2. 段内 μT/σT 有脏尾：负 μT、越窗 μT、σT 达 2.2 万秒的**常显哨兵**（静态背景，μT 定点 -13.1）。
   哨兵点必须保留且运动清零；按 μT 窗口裁剪会把整个房间/草席删掉。
3. `fixModel()` 有 `fixApplied` 只执行一次，换段后的新点云拿不到坐标校正 → 画面躺倒。

**时间语义**：`pos(t)=pos0+motion·(t−μT)`，`w(t)=exp(−0.5·(t−μT)²/σT²)`；
每段资产 `span=本段窗口`、`start=0`，播放时 uniform 写 `t_abs − seg.start`。

**产物与链路**：
- `verify/clip_window_npz.py`：窗口裁剪（保留 σT>50s 哨兵并清零其运动，σT≤2s）。
- `verify/make_real4dgs_onnx.py --native4d --compact-color`：静态基准 + motion.bin，
  48 通道 f16（800k 点 ~112MB/段）；时间走 GPU uniform，不逐帧推理。
- `verify/build_4dv_sequence.py --case <case>`：逐段解码→裁剪→导出，
  产出 `public/models/sequences/<slug>/NN.onnx|motion.bin` 与 `<slug>.json`
  （段路径写**相对路径**，避免单入口中间件给 JSON 根路径二次加前缀）。
- 引擎 `?seq=<清单>`：首段仍走常规 `?asset=` 加载；之后当前段走到 40% 预取下一段，
  到点隐藏旧模型→显示新模型→600ms 后 dispose；缓存只留「当前+下一段」。
  相机不重拟合（直接调 ONNXManager，绕开 setupCameraForFirstModel）。
- 目录：`_case_info` 发现清单即输出 `sequence` 与全片时长；
  作品墙标签显示「全片 50.0s · 10 段流式」，不再假装只播首段。

**护栏**：`verify/check_asset_catalog.py` 新增
「多段缺 motion / sidecar.duration≠本段窗口 / 清单段文件缺失 / 目录有清单但 url 无 seq=」四类失败断言。

**落地清单（2026-11-29）**：全片分段流式已启用 8 例 —— cat 50s/10 段、timtalk 45.7s/10、
timtalk_t1 45.7s/10（源无 SH，DC）、wedding 8s/2、corgi 8s/2、newjazz 30s/6（清单 6 段，
第 7 个 PLY 未被 timeOption 覆盖，不参与）、dance 50s/10、jazz 33s/7。
未启用：rocket（静态场景+官方 34s 相机轨迹，故意不挂 motion）；dance_color（上游高清缺
8/15 段文件，构建中止且不留半成品清单）；ysjf-sjg / shiku_dtwd（源本身单段，时间轴=μT 跨度）。

---

## 11. 作品墙补齐（2026-11-29 晚）

- **4DV 官方目录 = 12 例**：线上 `api/v1/viewer?showdemo=4dv` 与本地清单逐项 diff 为空；"下载不全面"的实际缺口只有
  dance_color 的 **1 个分段文件** `new_dance_color_seg2400-2706_mvc.4dv`（63.4MB）。已用 `4dv-local/tools/fetch_demo_cases.py`
  增量补下（skip 已完成 + .part 续传），15/15 齐 → `build_4dv_sequence.py --case dance_color` 重建为 **15 段 / 73.0s**
  全片流式（sidecar 归一化 distinct=1，实测 36.5s→第 8/15 段、69.35s→第 14/15 段）。
- **Gracia 本地 5 个流上墙**：`gracia-local/stream/*` 是之前下载的 mint v6 / rigel v4 私有流（2.5GB，**非高斯容器**）。
  原厂 viewer 的 demos.json 仅登记了 Fashion，现已补全 5 条，并给 `index.html` 增加 `?stream=<streamingId>` 深链。
  作品墙新增分组「Gracia 官方流（原厂渲染 · 非高斯）」，`renderer=iframe`、卡片明确标注「原厂私有流 · 非高斯 / iframe 嵌入」，
  不混入自研高斯引擎；海报由原厂渲染器逐场景截图生成（`gracia-local/posters/<id>.png`）。
- **当前墙**：23 张卡 = 12（4DV 官方采集）+ 6（Visionary ONNX）+ 5（Gracia 原厂流）；筛选 全部23 / 4DGS17 / 骨骼高斯1 / 原厂流5。
  目录接口 counts：total=38（含 15 张网格，归资产实验室）；门禁 `check_asset_catalog --api` 对 iframe 数量/URL/海报做断言。
