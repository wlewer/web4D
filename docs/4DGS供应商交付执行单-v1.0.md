# 4DGS 供应商交付执行单 v1.0（2026-12-04 逐帧 Mode C 修订）

> 2026-12-04
> **本单当前供应商唯一目标：逐帧静态 3DGS 4D 序列（Mode C）。**
> 不是 canonical 4DGS，不需要 fixed identity、同点数、点序、sequence_fit 或 ONNX/motion。
> 当前上传器/播放器的 sequence 模式尚未接入；先训练并自检，等 web4D 接通后再上传。
> 完整方案见 [逐帧静态3DGS_4D序列方案与交付规范-v1.0.md](./逐帧静态3DGS_4D序列方案与交付规范-v1.0.md)。

## 0. 只做这一条路线

```text
一个动作
= 同一机位 / 同一世界坐标 / 同一尺度下
  N 个完整静态 3DGS
播放器按时间轴逐帧切换
形成 4D 观感
```

供应商只负责训练/导出逐帧静态 3DGS；上传、清单、播放器切换、验收、上墙由 web4D 处理。

**不要做：** canonical 4D 模型、`sequence_fit`、ONNX/motion、fixed identity、强制同点数/同点序。旧 Mode B 不是本供应商目标。

## 1. 第一批样片

先交 **1 个动作**：

| 项目 | 要求 |
|---|---|
| 实际动作时长 | 1s 或 2s（按实际内容，不要复制尾帧） |
| 帧率 | 12fps 起做样片；24fps 可做高流畅档 |
| 帧数 | 1s@12=**13 帧**；2s@12=**25 帧**；1s@24=25；2s@24=49 |
| 机位 | 24 机位，1920×1080；同机位/同参数不变 |
| 点数 | 每帧 100k–160k；**不要求各帧相同** |
| SH | 每帧 3 阶（48 列）为佳；不同帧可不同阶，但颜色/曝光策略一致 |
| 文件 | `time_00000.ply …`，从 0 连续 |
| 体积 | 单动作 ≤4GB；160k 点约 40MB/帧 |
| 元数据 | `delivery.json` |
| 海报 | 单独一张 1920×1080/16:9 |

4 帧只能做切换链路验证，不是平滑 4D；正式样片建议至少 12–25 帧。

## 2. 目录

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

- 一个一级子文件夹 = 一个动作；
- 每帧一个完整静态 3DGS；
- `delivery.json`、README、posters 不会随 PLY 文件夹进入上传；海报在页面单独选择；
- 可以直接选作品根目录，页面按一级子文件夹拆分动作。

## 3. 每帧格式

- 标准 3DGS PLY：`x/y/z`、`opacity`、`scale_0..2`、`rot_0..3`、`f_dc_0..2`；
- SH 列数 3/12/27/48，单帧合法；
- 每帧可独立渲染；
- 无 NaN/Inf；
- 二进制 little endian 优先；
- **允许每帧点数不同、点序不同**；
- 单帧 ≤1GB，PLY 总量 ≤4GB。

## 4. 所有帧必须一致

1. 同一相机机位/同一套相机参数，不能变焦/换机位；
2. 同一世界坐标、单位、尺度；不能逐帧重新居中/缩放；
3. 同一朝向，不能逐帧翻转；
4. 同一背景策略：不能一帧有房间、一帧只有人物；
5. 同一 mask 策略；
6. 同一颜色/曝光策略，避免相邻帧亮度跳变；
7. 每帧有明确时间戳。

## 5. delivery.json（Mode C）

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

不要写 `fixed_identity: true`；本路线不要求。

## 6. 验收：逐帧 + 时序

### 逐帧

每帧单独检查，不达标只重训该帧：

- 可独立渲染；
- PSNR/SSIM；
- 前景覆盖率；
- 触边/出画比例；
- 点数/内存/文件大小；
- 无 NaN/Inf；
- 与同机位参考图比较轮廓/主体。

具体阈值按供应商自己的基线/场景标定，不写死成全局值。

### 时序

相邻帧比较：

- 亮度差；
- SSIM/感知相似度；
- 点数突变；
- 主体中心/bbox 跳变；
- 是否闪烁、爆点、背景撕裂。

单帧合格不等于序列合格；首批必须同时通过逐帧和时序检查。

## 7. 交付前自检（Mode C）

```bash
python tools/4dgs/check_static_sequence.py <动作文件夹>
```

它会检查：

- `time_00000.ply` 连续、≥2 帧；
- 标准 3DGS 字段、SH 列数；
- 每帧 N 可与别人不同；
- 单帧 ≤1GB、总量 ≤4GB；
- `delivery.json` 的 schema/mode/frames/frame_files/frame_times/points/sh_degree。

它不会检查相机/世界/背景一致性、NaN/Inf；这些由供应商声明并抽查。

**不要使用 `check_supplier_delivery.py` 检查本模式**——那是旧 canonical 模式，会错误要求同 N/fixed identity。

## 8. 当前 web4D 接入状态

- `/submit` 仍走旧 canonical `sequence_fit`；
- 播放器仍读 ONNX + motion；
- `static-3dgs-sequence` 上传/播放器**尚未接入**；
- 供应商现在先训练、整理、跑自检；等 web4D 确认接通后再上传。

web4D 要补：

1. 上传模式 `static-3dgs-sequence`，跳过 `sequence_fit`；
2. 帧清单/`delivery.json` 解析；
3. 播放器按时间加载、预取、释放 `time_*.ply`；
4. 资产目录/卡片标注“逐帧 4D 序列”；
5. 逐帧 + 时序验收。

## 9. 当前采集棚注意

- 480 帧硬上限：1s@12 ×24=312 帧可；2s@12=600 帧需解除/分块；
- 10fps 为主；需要 12fps 或 24fps 档；
- 现有 BrainStem 4 片只能做 4 帧样片，不是平滑 4D；
- 4 片点数不同在新路线下允许，但要有时间戳/清单；
- 4DV `.c.ply`/cat 原生分段不是本模式，需要另一条导入器。

## 10. 给供应商的一句话

> 只训练/导出同一机位、同一世界坐标、同一尺度下的逐帧完整静态 3DGS；每帧点数可不同，不需要 canonical/fixed identity/sequence_fit。命名 `time_00000.ply…`，附 `delivery.json`，先交 1 个动作 13/25 帧样片，用 `check_static_sequence.py` 自检。上传/播放器由 web4D 接入，当前尚未完成，先不要按旧 canonical 规则交。
