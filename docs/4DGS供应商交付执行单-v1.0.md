# 4DGS 供应商交付执行单 v1.0

> 逐帧静态 3DGS 4D 序列（非 canonical、点数可不同）见 [逐帧静态3DGS_4D序列方案与交付规范-v1.0.md](./逐帧静态3DGS_4D序列方案与交付规范-v1.0.md)；该模式的上传/播放器尚未接入。

> 2026-12-04 ｜ 这张单是执行摘要；完整条款见 [4DGS录制抽帧训练与交付规范-v1.0.md](./4DGS录制抽帧训练与交付规范-v1.0.md)。
> 目标：供应商按本单交付，当前 `/submit` 一次通过格式/点数/命名/体积检查；点序/坐标仍需供应商保证。

## 0. 先确认：你们交的是哪一种？

### 模式 B：标准逐帧 3DGS PLY（当前唯一可上传）

适用于：

```text
训练框架导出同一 canonical 4D 模型的时间采样
→ 每个动作一个文件夹
→ time_00000.ply ... time_000NN.ply
```

当前上传页 `/submit` 只支持这一种。

### 模式 A：原生 4D 分段包（类似 cat）

```text
<action>/00.c.ply ... + settings.json + timeOption/manifest + poster
```

- 这是 4DV 私有原生 4D 分段，不是逐帧 PLY；
- 当前 `/submit` 不接收，需要单独的 4DV 源导入器；
- 如要交模式 A，先和 web4D 确认导入器已接通，否则不要交。

**不要把模式 A 的 `.c.ply`、cat 的 10 段包、或 OpenSplat 4 个静态切片塞进当前 `/submit`。**

## 1. 模式 B 第一批样片（建议先交这个）

| 项目 | 要求 |
|---|---|
| 动作数 | 先交 **1 个动作** |
| 实际动作时长 | 1s 或 2s（不要用重复尾帧拉长） |
| 采集/训练 | 24 机位，1920×1080；24fps |
| 交付帧数 | 1s@24=**25 帧**；2s@24=**49 帧** |
| 点数 | 100k–160k |
| SH | 3 阶（48 列） |
| 文件 | `time_00000.ply …`，从 0 连续 |
| 体积 | 单动作约 1.0–2.0GB（49 帧×约 40MB） |
| 元数据 | `delivery.json` |
| 海报 | 单独一张 1920×1080/16:9 |

首批不要交 8s、不要交 193 个 PLY。

## 2. 文件目录（模式 B）

```text
BrainStem-delivery/
  BrainStem_S06_walk/
    time_00000.ply
    time_00001.ply
    ...
    time_00048.ply          # 2s@24；1s@24 到 00024
    delivery.json
  poster_BrainStem_S06.jpg  # 上传时在页面单独选
```

- 一个一级子文件夹 = 一个动作；
- `delivery.json`、README、posters 不会随 PLY 文件夹进入上传；海报在页面右侧单独选择；
- 可以直接选作品根目录，页面按一级子文件夹拆分动作。

## 3. 每个 PLY 必须满足

- 标准 3DGS PLY：`x/y/z`、`opacity`、`scale_0..2`、`rot_0..3`、`f_dc_0..2`；
- SH 列数 3/12/27/48，所有帧一致；
- 所有帧 `element vertex N` 一致；
- 所有帧点序对应（同一 canonical 点身份，训练方负责）；
- 全动作同一世界坐标/尺度/朝向；禁止逐帧重新居中；
- 无 NaN/Inf；
- 二进制 little endian 优先。

## 4. delivery.json 必填

```json
{
  "work": "BrainStem S06",
  "action": "walk",
  "fps": 24,
  "capture_fps": 24,
  "frames": 49,
  "duration": 2.0,
  "points": 150000,
  "sh_degree": 3,
  "coordinate_system": "Y-up, meters",
  "training": "4D/Deformable 3DGS",
  "fixed_identity": true,
  "export_script_version": "2026-12-04",
  "trainer": "供应商名称"
}
```

规则：

- `fps` 是**交付 PLY 的有效采样率**；
- 8s 只交 96 帧时：`fps=11.875`、`capture_fps=24`、`duration=8`；
- `duration=(帧数−1)/fps`；
- `points` 必须等于 PLY 的 N；
- `fixed_identity` 必须为 true。

## 5. 8s 动作怎么交

| 目标 | 训练采样 | 当前 `/submit` 交付 |
|---|---:|---:|
| 8s 全帧 | 193 帧（24fps） | **不交 193** |
| 8s 高细节 | 193 帧 | 96 帧，`fps=11.875` |
| 8s 常规 | 193 帧 | 48 帧，`fps=5.875`，仅慢动作 |
| 8s 全量 193 | 193 帧 | 走本地批量/流式导入或另行扩容 |

160k 点时：96 帧≈3.81GB，193 帧≈7.66GB；当前上传上限 4GB。

## 6. 禁止项

- 4 个关键帧 PLY 冒充一个动作；
- 每时刻独立 OpenSplat 3DGS 快照；
- canonical PLY + 单独变形 MLP，未导出逐帧 PLY；
- 4DV `.c.ply` 直接塞 `/submit`；
- WebM/MP4/海报当模型源；
- 1s 动画复制尾帧冒充 2s/8s；
- 文件名带 hash/版本号，例如 `time_00000_v2.ply`。

## 7. 交付前自检

```bash
python tools/4dgs/check_supplier_delivery.py <动作文件夹>
```

它会检查：

- `time_00000.ply` 连续命名；
- ≥12 帧；
- N 一致；
- 标准 3DGS 字段；
- SH 列数一致；
- 单文件 ≤1GB、总量 ≤4GB；
- `delivery.json` 字段、points、frames、duration、fixed_identity。

它**不能**证明点序、世界坐标一致性、NaN/Inf；这些由供应商声明并抽查。

## 8. 当前供应商采集棚注意

现状（供应商文档 + 实包）：

- 480 帧硬上限；
- 10fps 为主，**没有 24fps 档**；
- 24 机位×20 时刻=480，只能覆盖约 2s@10fps；
- 现有 BrainStem 是 4 个版本×4 个独立 OpenSplat 静态切片；
- 不是 canonical 4D，不能作为模式 B 交付。

因此 **P0 必须先做**：

1. 解除/分块 480 帧上限；
2. 增加 24fps；
3. 时间轴按实际动作；
4. 补前景 mask（质量项，不是上传字段）；
5. 先做 25/49 帧单动作样片，再谈 8s。

## 9. 验收顺序

1. 供应商先交 1 个动作 25/49 帧；
2. 跑 `check_supplier_delivery.py`；
3. `/submit` 上传、构建、预览；
4. 对照供应商自己的 4D 渲染 t=0/25/50/75/100% 截图；
5. 通过后再批量交动作；
6. 8s/193 帧不得直接走当前上传，先确认本地批量方案。

## 10. 证据索引

- 规范全文：`docs/4DGS录制抽帧训练与交付规范-v1.0.md`
- 供应商现状/容量：`docs/供应商4DGS现状对照与交付修正-v1.0.md`
- cat 原生分段参照：同上 §9–§11
- 自检工具：`tools/4dgs/check_supplier_delivery.py`
