# 逐帧静态 3DGS 4D 序列方案与交付规范 v1.0

> 2026-12-04
> 适用：供应商/训练方按 **N 个完整静态 3DGS** 交付一个动作，由 web4D 播放器按时间轴逐帧切换形成 4D 观感。
> 重要：这不是 canonical 4DGS，不使用 `sequence_fit`，也不要求固定点身份。
> 当前状态：本方案已定义；**上传器/播放器的 sequence 模式尚未接入**，详见第 8 节。

## 0. 产品定义

```text
一个动作
= 同一机位 / 同一世界坐标 / 同一尺度下
  N 个完整静态 3DGS
播放器按时间轴逐帧切换
形成 4D 观感
```

它不是“一个 canonical 4D 模型”，而是“逐帧 3DGS 4D 序列”。

因此：

- 每帧都是一个完整、可独立渲染的静态 3DGS；
- 允许每帧点数不同；
- 不要求相同点序；
- 不需要 `motion.bin`、ONNX 或 canonical 点 ID；
- 不要求 24GB GPU；CPU OpenSplat 逐帧训练即可；
- 代价是存储、加载和时序稳定性，而不是 canonical 约束。

## 1. 与旧 canonical 路线的区别

| 项目 | canonical 4DGS（旧） | 逐帧静态 3DGS 序列（本方案） |
|---|---|---|
| 每帧点数 | 必须一致 | 可以不同 |
| 点序 | 必须同一 canonical 点 | 不要求 |
| 训练 | 4D/形变模型一次训练 | 每个时刻独立静态 3DGS |
| 后端处理 | `sequence_fit → .4dgs → ONNX + motion` | 直接保存 `time_*.ply` + 清单 |
| 播放器 | ONNX 静态基准 + motion.bin | 按时间加载/切换静态 PLY |
| 时间表达 | motion/muT/σT | 帧索引 + 时间戳 |
| 画质风险 | 拟合误差、点身份 | 帧间跳变、闪烁、存储/加载 |
| GPU 要求 | 4D 训练通常更高 | CPU 静态训练可行，播放仍是 WebGPU |

**旧规范中的“点数一致、fixed_identity、禁止逐帧独立 3DGS”只适用于 canonical 路线；本方案不适用。**

## 2. 供应商交付格式

```text
BrainStem-delivery/
  BrainStem_S06_walk/
    time_00000.ply
    time_00001.ply
    ...
    time_00012.ply
    delivery.json
  poster_BrainStem_S06.jpg
```

- 一个一级子文件夹 = 一个动作 = 一张卡片；
- 每帧是一个完整静态 3DGS PLY；
- `time_00000.ply` 连续递增，帧号是文件名最后一组数字；
- 不要把 hash、版本号、训练步数放在帧号后；
- 所有帧放在动作文件夹根层；
- `delivery.json` 由供应商提供，当前上传器还不读取，但验收必须；
- 海报在页面单独选择，不随 PLY 文件夹上传。

## 3. 每帧必须满足

- 标准 3DGS PLY：`x/y/z`、`opacity`、`scale_0..2`、`rot_0..3`、`f_dc_0..2`；
- SH 列数 3/12/27/48，单帧合法；**不要求跨帧同 N、同点序**；不同帧可不同阶，但颜色/曝光策略要一致，切换出现颜色跳变时应统一阶数或重训；
- 每帧可独立渲染，不依赖前帧 GPU 点；
- 无 NaN/Inf；
- 二进制 little endian 优先；
- 单帧 ≤1GB；当前 PLY 总量 ≤4GB；
- 每帧点数可不同，但建议 100k–160k，避免加载和显存压力。

## 4. 所有帧必须一致

虽然点数/点序可以不同，但这些必须一致：

1. **同一相机机位/同一套相机参数**：不能每帧换机位或变焦；
2. **同一世界坐标/单位/尺度**：不能逐帧重新居中、缩放；
3. **同一朝向**：不能每帧翻转；
4. **背景策略一致**：同一背景，不能一帧有房间、一帧只有人物；
5. **mask 策略一致**：同一前景/背景处理方式；
6. **颜色/曝光策略一致**：避免相邻帧亮度跳变；
7. **时间戳明确**：每帧对应实际时间。

这几项如果每帧不同，即使单帧好看，连起来也会跳。

## 5. 帧数、FPS、时长

推荐按实际动作时长交付所有播放帧：

| 实际动作 | 12fps | 24fps |
|---|---:|---:|
| 1s | 13 帧 | 25 帧 |
| 2s | 25 帧 | 49 帧 |
| 4s | 49 帧 | 97 帧（单动作，注意 4GB） |
| 8s | 97 帧 | 193 帧（当前上传不适合） |

- 最少 2 帧（只验证切换链路）；
- 4 帧只能做关键帧预览，不是平滑 4D；
- 推荐 12–25 帧起做样片；
- 时长 = `(帧数−1)/fps`；允许每帧独立时间戳时以 `frame_times` 为准；
- 8s@24 的 193 帧按约 40MB/帧会超过 4GB，当前上传不适合，需走本地批量/流式或提高额度。

## 6. delivery.json

```json
{
  "schema": "web4d-static-3dgs-sequence/v1",
  "work": "BrainStem S06",
  "action": "walk",
  "mode": "static-3dgs-sequence",
  "fps": 12,
  "capture_fps": 12,
  "duration": 1.0,
  "frames": 13,
  "frame_files": ["time_00000.ply", "..."],
  "frame_times": [0.0, 0.0833, "..."],
  "coordinate_system": "Y-up, meters",
  "camera": "fixed virtual rig / camera id",
  "background": "consistent",
  "mask_policy": "consistent",
  "points": [159949, 151296, "..."],
  "sh_degree": [3, 3, "..."],
  "per_frame_metrics": {
    "psnr": [27.1, "..."],
    "ssim": [0.97, "..."],
    "coverage": [0.98, "..."],
    "border_pct": [0.01, "..."]
  },
  "training": "OpenSplat static per frame",
  "trainer": "供应商名称",
  "license": "供应商自有/已授权"
}
```

关键：**没有 `fixed_identity` 要求，也不要求 points 全部相同。**

## 6.1 交付前自检

```bash
python tools/4dgs/check_static_sequence.py <动作文件夹>
```

检查命名、帧数、标准字段、SH 列数、单帧/总量、`delivery.json` 的 schema/mode/frames/frame_files/frame_times/points/sh_degree；不检查点序、相机/世界坐标一致性、NaN/Inf。

不要使用 `check_supplier_delivery.py`（旧 canonical）检查本模式。

## 7. 验收：逐帧 + 时序两层

### 7.1 逐帧验收

每帧单独检查，不达标只重训该帧，不能整包混过去：

- 可独立渲染；
- PSNR/SSIM（供应商 holdout）；
- 前景覆盖率；
- 触边/出画比例；
- 点数/内存/文件大小；
- 无 NaN/Inf；
- 与同一相机参考图比较轮廓/主体。

具体 PSNR/SSIM 阈值按供应商自己的基线和场景标定，不写死成全局行业值。

### 7.2 时序验收

相邻帧比较：

- 相邻帧亮度差；
- 相邻帧 SSIM/感知相似度；
- 点数突变；
- 主体中心/bbox 跳变；
- 切换时是否闪烁、爆点、背景撕裂。

先记录基线，再找出异常帧；单帧合格不代表序列合格。

## 8. 当前代码状态（必须说明）

**尚未实现这条路线。**

现状：

- `/submit` 后端 `_build` 仍调用 `sequence_fit.py`，要求同 N/点序；
- 当前 engine 序列加载器读 `<case>/00.onnx + 00.motion.bin`，没有 `time_*.ply` 序列加载；
- 当前上传页只支持 canonical 逐帧拟合，不支持独立静态帧序列；
- `delivery.json` 当前只有校验工具，不是上传协议；
- 作品墙卡片仍指向 ONNX/motion 序列。

所以供应商现在不能把独立静态 3DGS 序列直接传 `/submit` 就播放；会卡在点数/点序/fixed_identity。

## 9. 要补的代码

### P0：交付契约与上传

1. 新增 `mode: static-3dgs-sequence`；
2. 上传后端识别该模式，**跳过 `sequence_fit`**；
3. 原样保存 `time_*.ply`；
4. 生成/读取 `delivery.json`；
5. 资产索引写入 `sequence` 模式、帧清单、时长、fps；
6. 发布门禁按“帧数≥2（推荐12+）”而不是 canonical 12/点序规则。

### P1：播放器

1. 新 `static-frame-sequence` 加载器；
2. 按时间选择帧索引；
3. 预加载当前±1帧，释放远处帧；
4. 切换时保持相机位置/朝向/目标；
5. 加载失败保留上一帧并提示；
6. 支持分段/大序列，不能一次把 N 帧全放显存。

### P2：验收与 UI

1. 逐帧 PSNR/SSIM/覆盖/触边；
2. 相邻帧亮度/SSIM/点数突变；
3. 上传页新增“逐帧静态 3DGS 序列”模式；
4. 卡片标明“逐帧 4D 序列”，不要标成 canonical 4DGS；
5. 失败帧清单可回传供应商重训。

## 10. 供应商当前 BrainStem 4 片怎么处理

S06 四片：

```text
159,949 / 151,296 / 156,446 / 160,114
```

在新路线下，它们**格式上可以作为 4 帧静态序列**，但：

- 只有 4 帧，只能做切换链路验证，不是平滑播放；
- 没有 `time_00000.ply` 时间和 `delivery.json`；
- 目录混有多个版本，需先按版本清理；
- 需要确认四帧同机位/同世界坐标/同尺度/同背景；
- 当前 `/submit` 仍会拒绝，需先接第 9 节模式。

第一批建议：选一个版本，补 12–25 帧，按 `time_*.ply` 交付，先验证逐帧和时序。

## 11. 与 cat 案例的关系

`cat/200w+sh2_v2` 是 **4DV 原生 4D 分段包**，不是逐帧静态 3DGS：

- 每个 `.c.ply` 是 5s 原生 4D 段；
- 由 `settings + timeOption` 串成 50s；
- 当前 `/submit` 不接收。

cat 只能作为效果参照；逐帧静态 3DGS 路线不是把 cat 的 `.c.ply` 直接塞进上传页，而是另一条独立交付模式。

## 12. 一句话给供应商

> 不需要 canonical 4D，也不需要所有帧点数一致。请按同一机位、同一世界坐标、同一尺度，交付该动作每个播放时刻的完整静态 3DGS PLY：`time_00000.ply…`，附 `delivery.json` 说明 fps、时长、帧数、相机、背景、mask；每帧单独验收，再做相邻帧时序验收。当前上传器还在 canonical 模式，逐帧序列加载器需要先接入；接好后按本方案验收。
