# 4DGS 供应商交付规范 v1.1（唯一执行版）

> 2026-12-05
> 供应商只做一件事：**把一个动作的每个播放时刻训练成一个完整静态 3DGS，并按固定命名导出 PLY。**
> 不需要播放器、转码、ONNX/motion、canonical 4D、fixed identity、meta、海报或清单。
> 上传、排序、播放器、验收、上墙、海报生成全部由 web4D 负责。

## 0. 唯一交付模式

```text
<ModelName>/
  <ModelName>_<Action>_12fps/
    time_00000.ply
    time_00001.ply
    ...
```

示例：

```text
RobotExpressive-S07/
  RobotExpressive-S07_Dance_12fps/
    time_00000.ply
    time_00001.ply
    ...
    time_00024.ply
```

命名由三段组成：

```text
模型名称_动作名称_12fps
```

- `ModelName`：模型完整标识，含版本，例如 `RobotExpressive-S07`；
- `Action`：动作名称，例如 `Dance`；
- 固定 `12fps`；
- 只允许字母、数字、`_`、`-`，不要空格、中文、日期、hash；
- 帧文件固定 `time_00000.ply` 起，5 位补零；
- 不允许 `00000.ply`、`frame_*.ply`、hash/版本号后缀等变体。

## 1. 唯一帧率：12fps

| 实际动作时长 | 必须帧数 |
|---|---:|
| 1s | 13 |
| 2s | 25 |
| 4s | 49 |
| 8s | 97 |

- 不交 24fps/10fps 版本；
- 4 帧只能做链路原型，不作为正式动作；
- 1s@12=13 帧、2s@12=25 帧；
- 首批先交 1 个动作、1s、13 帧样片。

## 2. 供应商必须做

- 录制；
- 每个时刻训练一个完整静态 3DGS；
- 每帧可独立渲染；
- 同一动作所有帧同一机位、同一世界坐标、同一尺度、同一朝向；
- 同一背景、mask、颜色/曝光策略；
- 每帧无 NaN/Inf；
- 按 `time_00000.ply…` 时间顺序导出；
- 一个动作一个文件夹，一个版本；
- 单帧 ≤1GB；单动作建议 ≤4GB；
- 如果超过 4GB，不要删帧/降点/降 SH，直接联系 web4D 走本地导入。

## 3. 供应商必须不要做

- 不要做 canonical 4D、形变模型；
- 不要转 ONNX/motion.bin；
- 不要执行 `sequence_fit`；
- 不要写播放器/上传器；
- 不要写 `delivery.json`、meta、清单；
- 不要做 PSNR/SSIM 门禁；
- 不要做海报；
- 不要重新命名成其它格式；
- 不要混入多个版本、不同机位、不同背景。

## 4. 每帧 PLY 必须包含

- `x y z`
- `opacity`（logit）
- `scale_0..2`（log scale）
- `rot_0..3`（四元数 w,x,y,z）
- `f_dc_0..2`
- `f_rest_0..`（SH 高阶；0/9/24/45 列，对应 deg0/1/2/3）

格式：

- 标准 3DGS PLY；
- `binary_little_endian` 优先；
- 每帧 SH 列数合法；
- 点数可以不同，建议 100k–160k；
- 不允许 GLB/OBJ/SPLAT/视频代替。

## 5. 交付目录

```text
RobotExpressive-S07/
  RobotExpressive-S07_Dance_12fps/
    time_00000.ply
    time_00001.ply
    ...
    time_00024.ply
```

- 选这一个动作文件夹交给 web4D；
- 多个动作时，各自使用 `<ModelName>_<Action>_12fps` 文件夹；
- 不需要 `posters/`、README、meta；
- 如果现有文件已有 meta，可以保留但不参与验收，不需要改名。

## 6. 当前节奏

- 当前 `/submit` 仍是旧 canonical 模式；
- 逐帧静态 3DGS 上传/播放器还没接；
- 供应商先训练、按本规范命名、导出 PLY；
- 等 web4D 通知 Mode C 接通后再上传；
- 先交 1 个动作 13 帧样片。

## 7. 一句话

> 只交：`<ModelName>/<ModelName>_<Action>_12fps/time_00000.ply…`。每帧是完整静态 3DGS，点数可不同；不做 canonical、ONNX、播放器、meta、海报、清单。其余由 web4D 处理。
