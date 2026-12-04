# 4DGS 供应商交付执行单 v1.0（逐帧静态 3DGS）

> 2026-12-04
> **供应商只需要完成：录制 → 每时刻训练一个完整静态 3DGS → 按时间顺序导出 PLY。**
> 不需要播放器、不需要转码、不需要 ONNX/motion、不需要 canonical 4D、不需要 fixed identity。
> 上传、清单、播放器、验收、上墙由 web4D 负责。
> 本单是供应商唯一执行版；内部开发方案不发给供应商。

## 0. 交付目标

```text
一个动作
= 同一机位 / 同一世界坐标 / 同一尺度下
  N 个完整静态 3DGS
```

每帧是一个完整、可独立渲染的 3DGS；播放器由 web4D 按时间切换。

**供应商不用做：**

- 不需要所有帧点数一致；
- 不需要点序一致；
- 不需要 canonical 点 ID；
- 不需要 `sequence_fit`、ONNX、motion.bin；
- 不需要写播放器、`delivery.json`、PSNR/SSIM 门禁；
- 不需要 24GB GPU。

## 1. 只需要交这个

```text
BrainStem-delivery/
  BrainStem_S06_walk/
    00000.ply
    00001.ply
    ...
    00012.ply
    README.txt              # 可选，写动作名/fps/时长/帧数/授权
  poster.jpg                # 可选
```

或使用推荐命名：

```text
time_00000.ply
time_00001.ply
...
```

- 一个一级子文件夹 = 一个动作；
- 每帧一个完整静态 3DGS PLY；
- 按时间顺序排列；
- 文件名不要带 hash/版本号/训练步数在帧号后面；
- 点数可以不同，尽量每帧完整、无 NaN/Inf；
- 单帧 ≤1GB，单动作总量尽量 ≤4GB；
- 相机、世界坐标、尺度、朝向、背景、mask、颜色策略保持一致。

### README.txt 可选内容

```text
action: walk
fps: 12
duration: 1.0
frames: 13
camera: fixed virtual rig
coordinate_system: Y-up, meters
license: 自有/已授权
```

没有 README 也可以；web4D 可以在上传时补 fps/时长/动作名。

## 2. 每帧 PLY 格式

每帧必须是标准 3DGS PLY，至少包含：

- `x y z`
- `opacity`（logit）
- `scale_0..2`（log scale）
- `rot_0..3`（四元数，w,x,y,z）
- `f_dc_0..2`
- `f_rest_0..`（SH 高阶；0/9/24/45 列，对应 deg0/1/2/3）

要求：

- `format binary_little_endian 1.0` 优先；
- 每帧可独立渲染，无 NaN/Inf；
- SH 列数每帧合法；不同帧可不同阶，但颜色/曝光策略一致；
- 点数可以不同，建议每帧 100k–160k；
- 单帧 ≤1GB，单动作总量尽量 ≤4GB。

## 3. 帧数建议

| 实际动作 | 12fps | 24fps |
|---|---:|---:|
| 1s | 13 | 25 |
| 2s | 25 | 49 |
| 4s | 49 | 97 |
| 8s | 97 | 193（当前上传不适合） |

- 4 帧只能做切换链路验证，不是平滑 4D；
- 推荐先交 1 个动作、1s、12–25 帧；
- 首批不要交 8s/193 帧。

## 4. 供应商当前采集棚注意

- 480 帧硬上限：1s@12 ×24=312 帧可；2s@12=600 帧需解除/分块；
- 10fps 为主；需要 12fps 或 24fps 档；
- 现有 BrainStem 4 片可以作为 4 帧样片，但点数不同在新路线下允许；不是平滑播放；
- 先做 1 个动作样片，再批量。

## 5. 由 web4D 负责的部分

1. 接收 `time_*.ply` / 顺序 PLY；
2. 生成内部帧清单/时间轴；
3. 按时间加载、预取、释放帧；
4. 逐帧可渲染性、点数、文件检查；
5. 逐帧 PSNR/SSIM/覆盖/触边（在 web4D 侧做）；
6. 相邻帧亮度/SSIM/点数突变检查；
7. 资产目录、卡片、上墙；
8. 不合格帧清单回传。

## 6. 当前状态

- `/submit` 仍走旧 canonical `sequence_fit`；
- 播放器仍读 ONNX + motion；
- 逐帧静态 3DGS 的上传/播放器**尚未接入**；
- 供应商现在先训练、整理、导出 PLY；
- 等 web4D 确认接通后再上传，避免按旧规则白折腾。

## 7. 一句话

> 你们只负责把同一机位、同一世界坐标下的每个时刻完整静态 3DGS 训练并导出为 PLY，按时间顺序放在动作文件夹里；点数可不同，不用 canonical、不用 ONNX/motion、不用写播放器/清单。上传和播放器由 web4D 做；当前上传器尚未接入这条模式，先准备样片。
