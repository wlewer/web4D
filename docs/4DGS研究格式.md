# 4DGS 格式研究（本地真实渲染的格式依据）

> 2026-11-15 · v1.0 · web4D 自研 4DGS 引擎格式逆向与契约台账
> 目的：把「4DV `.c.ply` / Gracia `.mint` / Visionary ONNX 契约 / 我们引擎 ONNX 契约」
> 四种格式的**真实位布局与语义**记录在案，作为自研引擎本地真渲染的依据。
> 所有结论均经 `verify/` 下的探针或原厂 WASM 真值校准，不靠推断。

---

## 0. 一句话总览

| 来源 | 容器格式 | 是不是高斯？ | 自研引擎能否本地渲染 | 依据 |
|---|---|---|---|---|
| **4DV.ai** | 压缩 `.c.ply`（packed position/rotation/scale/color/motion/time） | ✅ 高斯 | ✅ 已解码转 ONNX（婚礼/火箭 HQ） | `verify/decode_4dv_ply.py` |
| **Gracia** | `.mint` 分片（`SANT\x01`，fileType=mint v6，renderer=rigel v4） | ❌ 神经体渲染体积视频 | ❌ 范式不兼容（需重做 3DGS） | `gracia-local/stream/*/metadata.json` |
| **Visionary**（开源） | ONNX（Gaussian Generator 契约，5 独立张量） | ✅ 高斯 | ✅ 契约参考（Apache-2.0） | `vendors/Visionary/onnx-export/` |
| **自研引擎 :3001** | ONNX（`gaussian_f16[N,10]`+`color_sh[N,48]`+`num_points`） | ✅ 高斯 | ✅ 生产契约 | `4dgs-viewer/src/ONNX/onnx_gpu_io.ts` |

---

## 1. 4DV 压缩 `.c.ply` 格式（已逆向 · 原厂 WASM 真值校准）

### 1.1 文件结构

```
<header 文本> end_header\n
<chunk 段>  nc × 28 × float32         // 每个 chunk 的 min/max 包围盒与属性范围
<vertex 段> nv × 6  × uint32          // 每个高斯的 6 个 packed u32
```

头部 `element chunk <nc>` / `element vertex <nv>`。字节数必须严格等于 `header + nc*28*4 + nv*6*4`（解码器有断言）。

### 1.2 chunk 字段（28 个 float32）

| 索引 | 含义 |
|---|---|
| 0..2 | `min_x, min_y, min_z` |
| 3..5 | `max_x, max_y, max_z` |
| 6..8 | `min_log_scale_x/y/z` |
| 9..11 | `max_log_scale_x/y/z` |
| 12..14 | `min_sh0_r/g/b`（颜色 DC 下界） |
| 15..17 | `max_sh0_r/g/b` |
| 18..20 | `min_motion_x/y/z` |
| 21..23 | `max_motion_x/y/z` |
| 24..25 | `min/max_time_scale`（σT 的 log 范围） |
| 26..27 | `min_time / max_time`（muT 范围） |

### 1.3 vertex 6 个 u32（每高斯）

| 列 | 内容 | 解包 |
|---|---|---|
| 0 | position | `unpack111011` → [0,1]³，`pos0 = mix(min_xyz, max_xyz, q)` |
| 1 | rotation | `unpack_rotation`：2bit mode + 3×10bit smallest-three → 单位四元数 (w,x,y,z) |
| 2 | scale | `unpack111011` → `scale = exp(mix(min_log_scale, max_log_scale, q))` |
| 3 | color | `unpack8888` → RGBA8 → `rgb = 0.5 + sh0*SH_C0`（读的是最终 RGB 而非 SH DC） |
| 4 | motion | `unpack111011` → `motion = mix(min_motion, max_motion, q)` |
| 5 | packed_time | 见 1.4 |

### 1.4 packed_time 位布局（**关键 · 已用原厂 WASM 真值校准 R²=1.000000**）

```
bits[ 0:11] 恒 0（保留 / 生命周期标志）
bits[11:21] 10bit → muT    = mix(min_time,       max_time,       q10)   q10 = bits/1023
bits[21:32] 11bit → logσT  = mix(min_time_scale, max_time_scale, q11)   q11 = bits/2047
σT = exp(logσT)     σ² = σT²
```

### 1.5 4D 语义（完全照抄原厂 WGSL）

```
pos(t)     = pos0 + motion * (t - muT)          // 位置线性运动
w(t)       = exp(-0.5 * (t-muT)² / σ²)          // 时间门控（外观）
opacity(t) = base_opacity * w(t)
```

> 这是 **FreeTimeGS 路线**（space-time）：线性运动 + 时变不透明度门控。

### 1.6 婚礼 vs 火箭：同格式、不同语义（本轮核心教训）

| 维度 | 婚礼（`100w+sh0_v2`，2 段） | 火箭（`40w+sh0`，7 段） |
|---|---|---|
| 分段语义 | 时间窗/连续采样 | **同一静态场景的 LOD/流式切片**（bbox 完全相同、点数各异） |
| `motion` | 有分布（真实形变） | 逐段 p50=0（近静态位置） |
| `σT` | 紧门控（p05=0.035s，渐入渐出） | 65% 巨大(≈22026 恒显) + 35% 紧门控 → 靠**外观门控**演化 |
| `muT` | -1.19 ~ 9.58s | -50 ~ 31.37s（7 段重叠，真实时间轴 81s） |
| 本地渲染策略 | 单文件全量 + `span=11` | **全 7 段聚合** + `span=81 start=-50` |

> **教训**：不能对同格式资产套同一组转码参数。先核对 `motion/muT/σT` 分布与分段语义，
> 否则会得到「只覆盖部分点 / 整场景刚性平移 / 时间轴截断」的退化结果。

---

## 2. Gracia `.mint` 格式（**神经体渲染，非高斯** · 本轮结论）

### 2.1 证据

`gracia-local/stream/<streamingId>/metadata.json`：

```json
{ "fileType": { "type": "mint", "version": 6 },
  "renderer": { "type": "rigel", "version": 4 },
  "withAudio": true, "videoDuration": 0.0, "slowMoAllowed": true }
```

分片 `chunks/N.bin` 头：魔数 `SANT\x01`（`0x53414e54` + version 1），随后是块索引/长度等字段。
`header.json` 是 base64 二进制块（rigel 网络/帧索引映射）。

### 2.2 判断

- `mint v6` + `rigel v4` + `GraciaWebCore.js`（AI 推理）→ 这是 Gracia 的**神经体渲染体积视频**。
- 它是「学习式表示 + 推理重建」管线，**输出的不是高斯点云**，与高斯 splatting 范式不同。
- 因此**无法**像 4DV `.c.ply` 那样直接解码成 `[N,10]+[N,48]` ONNX 喂给自研引擎。

### 2.3 若要本地真渲染时装的唯一路径

从 Gracia 解码出的帧**重新做 3DGS 重建**（如 4DGaussians/Instant4D 类方法）→ 得到自有高斯 →
再走本引擎 ONNX 契约。属研究级工程且涉及第三方资产 IP，**未排期**。
当前诚实做法：Gracia 时装保留原厂 iframe（真实采集，只是 vendored 神经渲染），
Player 标签「Gracia 时装（原厂·非高斯）」。

---

## 3. Visionary ONNX 契约（开源 Gaussian Generator · Apache-2.0）

来源：`vendors/Visionary/onnx-export/ONNXExample-4dgs/`（官方 4DGS 导出示例）。

```
输入：  camera float32[B,16]   （相机矩阵，可省略）
        time   float32[B,1]    （归一化时间）
输出：  positions float32[N,3]
        scales    float32[N,3]     // 线性尺度（非 log）
        rotations float32[N,4]     // 四元数 (w,x,y,z)
        colors    float32[N,3]     // RGB（0..1）
        opacity   float32[N,1]     // 0..1
```

> 示例 `onnx_new.py` 是**常数输出**（忽略 time，把静态 3DGS PLY 直出）；
> 真正的时变 4DGS 在 `onnx_template.py`（含时间维逐帧推理）。
> 注意：Visionary 契约把颜色作为 RGB 独立张量，而 SH 需在引擎侧处理。

---

## 4. 自研引擎 ONNX 契约（生产契约 · `4dgs-viewer`）

来源：`4dgs-viewer/src/ONNX/onnx_gpu_io.ts` + `4dgs-viewer/tools/make_4dgs_onnx.py`。

```
输入：  time   float32[1]            // 归一化时间 0..1
输出：  gaussian_f16 float16[N,10]   // [px,py,pz, opacity, m00,m01,m02,m11,m12,m22]
        color_sh    float16[N,48]    // SH 系数（前 3 = DC）
        num_points  int32[1]         // = N
```

- `gaussian_f16` 第 4 位是 **opacity**，后 6 位是协方差上三角 `cov6`。
- `color_sh` 前 3 项 = SH DC，需 `(rgb-0.5)/SH_C0` 反算（`SH_C0=0.28209479177387814`）。
- 4D 节点图：`t=start+time*span` → `pos=POS0+MOTION*clamp(t-muT,±dt_clamp)` →
  `op=OP0*exp(-0.5*(t-muT)²/σ²)` → Concat(pos,op,cov6) → Cast fp16。
- **降级陷阱**（曾在 `verify/make_real4dgs_onnx.py`）：`sigma_clamp=2.0` 抬 σ² 塌静态云、
  `dt_clamp=0.2` 砍运动、`max_scale=0.05` 滤细节、低采样 + `span` 截时间轴。
  去掉这些即「HQ」版（婚礼 40 万点 / 火箭 80 万点）。

---

## 5. 跨格式映射表（4DV → 自研 ONNX）

| 4DV 字段 | 自研 ONNX 目标 | 变换 |
|---|---|---|
| `pos0` | `POS0` | `(pos0 - center) * s`（s=2/extent） |
| `motion` | `MOTION` | `motion * s` |
| `cov6`（由 quat+scale 算） | `COV6` | `cov6 * s²`，对角线下限 2e-8 |
| `opacity` | `OP0` | clip 0..1 × opacity_gain |
| `muT` | `MUT` | 原值 |
| `σT` | `INV_SIGMA2` | `1/σT²` |
| `sh0`（最终 RGB） | `color_sh[:,0:3]` | `(rgb-0.5)/SH_C0` |

---

## 6. 渲染对接的三个坑（本轮实测 · 火箭/婚礼）

> 格式解码正确 ≠ 画面正确。**取景 / 时间轴 / 运动项**任一项算错，结果就是
> 「一片糊面」或「一秒播完」。三条都能用离线投影预览自检，不需要 GPU。

### 6.1 取景：4DV 各资产的世界尺度差 300 倍

| 资产 | `pos0` bbox 最长边 | 原厂 `settings.json` 相机 | 结论 |
|---|---|---|---|
| wedding | 26.7 单位 | `position [0,1.5,6] target [0,1,0]`（**已是归一化尺度**） | 按 p1..p99 归一化即可 |
| rocket | **8858 单位** | `position [0,40,120] target [0,40,0] fov 50`（**原始世界尺度**） | 必须按官方视野归一化 |

火箭按全场景 bbox 归一化时，塔高 ~74 单位被压成 8858 的 1/80 → 画面中央一团糊面（实测缺陷）。
正确做法：取官方相机视野高度 `2×120×tan(25°) ≈ 112` 单位作取景范围，再留 1.2 倍边距（136）避免塔顶贴边：

```bash
--norm-center 0,38,0 --norm-extent 136
```

→ 新增 `--norm-center` / `--norm-extent`，直接对齐原厂 `settings.json` 的相机取景。

### 6.2 时间轴：`CYCLE_SECONDS` 必须等于资产真实时长

真时长写在原厂 `settings.json` 的 `animTracks[0].duration`：

| 资产 | 官方时长 | 旧引擎 | 后果 |
|---|---|---|---|
| rocket | **34s**（60fps，相机 X 从 −251 扫到 +250） | 写死 4s | 8.5 倍速，体感"只有一秒钟" |
| wedding | 8s | 写死 4s | 2 倍速 |

修复：`ASSETS[key].duration` 驱动 `CYCLE_SECONDS`；Player 内嵌侧 `GS_MODEL_DURATION` 同步。

### 6.3 运动项：4DV `motion` 含极端离群点

`rocket` 聚合后 motion L2 范数 p50=3.8e-3、p95=0.36、**max=2.22（归一化后）**。
少数离群点 × `dt`（最大 84s）→ 单点位移 62 个引擎单位 → 整屏飞散。

而 7 段 `pos0` bbox 完全相同、`Y_p50` 不随段序递增 → **rocket 是「静态场景 + 相机环绕」**，
不是形变动画。因此静态资产应 `--zero-motion`，时间维只由 `sigmaT` 门控表达
（实测 t=0→34s 可见点 36.5 万→19.6 万：火箭本体在塔上→消失，塔架常驻）。

### 6.4 离线自检（无 GPU 也能验）

`verify/render_onnx_preview.py` 用引擎同款相机（eye `[0,1.2,4.2]`、水平 FOV 45°）把 ONNX 点云投影成 PNG。
判据：塔/人物**竖直、完整、占满画面**；糊面 = 取景错，拖尾飞散 = 运动项错。

```bash
python verify/render_onnx_preview.py \
  --onnx 4dgs-viewer/public/models/real4dgs-rocket-hq.onnx \
  --t 0 --out verify/preview-rocket-framed.png
```

### 6.5 坐标系：Y-up 资产会被引擎多转 180°（倒立）

Visionary 的 `GaussianModel.getTransformMatrix()` 对模型恒乘一层 `diag(1,-1,-1)`
（OpenCV 系修正，`app/GaussianModel.ts:179-188`）。4DV 的资产本身是 **Y-up**
（`settings.json` 相机 `position[0,40,120] → target[0,40,0]` 同高平视，地面 `y≈0`），
于是被多转 180° → 地面在上、塔架朝下。

三点判据：

1. **离线 Y-up 投影正立**（6.4 出图）→ 数据没错，别去改点云。
2. **删掉 `VIEWPORT_Y_FLIP` 反而更倒** → 投影层那一次翻转是必须的，别动 `preprocess.wgsl`。
3. `--model-opencv` 重渲（`pos=(x,-y,-z)`）与现场截图一致 → 实锤是模型矩阵。

修复在引擎侧派生层做（`4dgs-viewer/src/web4d-boot.ts` 的 `FIX_TABLE`），
`?fix=auto` 抵消成 identity。注意 GaussianModel 路径**每帧** `syncTransformToGPU()`
用 TRS 重算 → 只能改 `rotation`（`D × RotX(π) = I`），改 `pc.transform` 会被覆盖。

```bash
# 复现：两张图并排看，一张正立一张倒立
python verify/render_onnx_preview.py --onnx <asset>.onnx --t 0.22 --out upright.png
python verify/render_onnx_preview.py --onnx <asset>.onnx --t 0.22 --model-opencv --out flipped.png
node verify/sim-coord-system.cjs   # 数值层看 ndc.y 符号
```

---

## 7. 复现命令

```bash
# 4DV .c.ply 解码（单文件）
.venv/Scripts/python.exe verify/decode_4dv_ply.py <xx.c.ply> --out x.npz --color-mode sh

# 火箭：7 段聚合（多文件，见 verify/rocket_seg）+ 生成 HQ ONNX
# 关键：--norm-center/--norm-extent 对齐原厂 settings.json 取景；--zero-motion 因资产是静态场景
.venv/Scripts/python.exe verify/make_real4dgs_onnx.py \
  --npz verify/rocket-full.npz --out 4dgs-viewer/public/models/real4dgs-rocket-hq.onnx \
  --n 800000 --span 34 --start 0 \
  --norm-center 0,38,0 --norm-extent 136 --zero-motion \
  --dt-clamp 100 --sigma-clamp 0 --max-scale 0 \
  --report verify/real4dgs-rocket-hq-report.json

# 婚礼 HQ
.venv/Scripts/python.exe verify/make_real4dgs_onnx.py \
  --npz verify/real4dgs-wedding-full.npz --out 4dgs-viewer/public/models/real4dgs-wedding-hq.onnx \
  --n 400000 --span 11 --start -1.2 --dt-clamp 100 --sigma-clamp 0 --max-scale 0

# 离线投影自检（无 GPU 也能验取景/朝向/是否完整）
.venv/Scripts/python.exe verify/render_onnx_preview.py \
  --onnx 4dgs-viewer/public/models/real4dgs-rocket-hq.onnx --t 0 --out verify/preview-rocket.png

# 浏览器验证：:3001/?model=hq 或 ?model=rocket（桌面 Chrome + WebGPU）
```

---

## 8. 合规边界

- 4DV `.c.ply` / 转码 ONNX：版权归 4DV.ai，**仅本机技术验证**，`.gitignore` 已排除 `public/models/real4dgs-*.onnx`。
- Gracia `.mint` / `gracia-local/`：第三方版权，仅本机镜像，不得商用/再分发。
- Visionary 引擎与示例契约：Apache-2.0，可改可发可商用。
