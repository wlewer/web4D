# 4DGS 规范对照与墙内参考 v1.0

> 修订：2026-12-03（同步正式 12 帧/发布门禁与容量口径）

> 分析对象：[4DGS录制抽帧训练与交付规范-v1.0.md](./4DGS录制抽帧训练与交付规范-v1.0.md)
> 日期：2026-12-03 ｜ 范围：`/submit` 交付链路、作品墙 4DGS/3DGS 资产、4DGS 行业格式现状。

## 0. 先给结论

1. **这份规范不是 4DGS 行业标准，而是 web4D 的项目交付规范。**
2. 其中一部分是行业事实/通行做法：
   - 3DGS 的 `.ply` 字段与 SH 布局是事实标准（`.ply` 归档，`.spz`/`.sog` 为压缩分发）；
   - 多机位同步、固定机架、统一标定、固定曝光/白平衡，是专业体积采集的通行做法；
   - 4DGS **没有**统一的容器/交换标准，4DV `.c.ply`、Gracia `.mint`、4D-GS ckpt、FreeTimeGS 都是私有或半私有。
3. 另一部分是 **web4D 自己的工程约束**，不能对外宣称是行业标准：
   - 正式资产每动作至少 12 帧、推荐 24–48 帧（少帧仅测试，发布门禁拒绝）；
   - 所有帧点数相同、点序对应；
   - 一个动作一个文件夹、`time_00000.ply` 命名、`(帧数−1)/FPS` 时长；
   - 1–32 个动作、单文件 1GB、PLY 总上传 4GB、2000 个 PLY 帧（海报另计）；
   - 上传后 `sequence_fit → .4dgs → ONNX + motion.bin`，以及 `fit=1&bbox` 预览。
4. **作品墙上的 4DV 作品能作为“渲染/时间分段”参考，但不能证明录制、训练、命名规范达标。**
   - 它们是官方 demo 的已成品 4D 资产（甚至只是 ONNX 转换产物），不是逐帧 3DGS PLY；
   - 采用 `<case>/00.onnx + 00.motion.bin + <case>.json` 的全片分段命名，不是本规范的动作文件夹命名；
   - `license.json` 明确 `research-only`，不能当商用训练素材。

## 1. 规范逐条性质

| 规则 | 性质 | 代码是否强制 | 判定 |
|---|---|---|---|
| PLY 必需字段 `x/y/z/opacity/scale_*/rot_*/f_dc_*` | 3DGS 事实标准 | `sequence_fit.py` 检查必需列 | 行业兼容 |
| `rot_0..3 = w,x,y,z`、`scale` 为 log、`opacity` 为 logit | INRIA 3DGS 约定 | 读取时按约定还原 | 行业兼容 |
| SH 通道块布局，总列数 3/12/27/48 | 3DGS 事实标准 | `sequence_fit`/`to_onnx` 重排 | 行业兼容 |
| 所有帧点数一致 | 本项目拟合前提 | 后端预检 + `sequence_fit:187` | 项目硬约束，不是行业标准 |
| 所有帧点序一致 | 本项目拟合前提 | **只能假设，无法从 PLY 头验证** | 训练方责任；当前代码不可证明 |
| 正式每动作 ≥12 帧 | 本项目实测阈值 | 前端/后端 <12 拦截；少帧仅预览，发布门禁拒绝 | 项目约束；不是行业标准 |
| 推荐 24–48 帧 | 本项目经验 | 仅提示 | 项目建议 |
| 固定 FPS；`duration=(N−1)/FPS` | 本项目时间采样约定 | 前端自动建议 + `sequence_fit` 等间隔 | 工程约定 |
| 一个动作一个文件夹 | 本项目上传分组 | 前端按选中文件夹分组 | 项目约定 |
| 帧号是文件名最后一组数字 | 本项目排序实现 | 前端 `natural` + `sequence_fit._list_frames` | 项目约定 |
| 多机位同步/固定机架/标定 | 专业采集通行做法 | 仓库无采集代码，无法强制 | 行业实践，不是正式标准 |
| 单文件 1GB、PLY 总 4GB、≤32 动作/2000 PLY 帧（海报另计） | 本项目上传/运维限制 | 后端硬校验 | 项目约束 |
| 构建后预览、朝向纠正、确认上墙 | 本项目发布流程 | 前端/后端门禁 | 项目流程 |
| 输出 ONNX + motion.bin | 本项目 native4d 契约 | `to_onnx.py` | 内部格式，不是行业标准 |

**关键缺口**：`sequence_fit.py` 能检查点数是否相等，但无法检查第 i 个点在两帧中是否真的是同一个高斯；点序、世界坐标一致性、是否逐帧重新居中，都只能靠训练/导出流程保证。

## 2. 行业标准对照

### 2.1 3DGS

- `.ply` 是事实标准/归档格式；`.spz`、`.sog` 是压缩分发格式；Khronos 已有 `KHR_gaussian_splatting` 方向。
- 本规范的 PLY 字段、四元数顺序、log scale/logit opacity、SH 通道块，和 INRIA 3DGS 生态一致。
- 但本规范没有要求 `.spz/.sog`，也没有做 PLY 版本/扩展字段的正式 schema；它是 **3DGS PLY 的一个项目 profile**。

### 2.2 4DGS

- 4DGS 没有统一标准：4DV 使用私有 `.c.ply` + `settings.json`（FreeTimeGS 变体）；Gracia 使用私有 `.mint`（甚至不是高斯）；4D-GS/FreeTimeGS 各自私有；MPEG 动态 3DGS 仍在标准征集阶段。
- 因此本规范的 `ONNX + motion.bin`、`.4dgs`、`<case>.json` 都不是行业标准，只是 web4D 的内部交付/渲染契约。
- 4DV 官方资产能证明“多机位采集 + 原生 4D 数据 + 5 秒时间窗 + 分段流式”是可行的产品路线，但不能证明其训练代码/命名规范公开或可复用。

## 3. 当前链路达标情况

| 环节 | 当前仓库事实 | 本项目规范 | 行业标准 |
|---|---|---|---|
| 录制 | 仓库没有采集代码/原始多机位素材；4DV demo 只有成品 | 只能要求交付方遵守，无法自动验收 | 多机位同步/标定是实践，不是正式标准 |
| 抽帧 | 仓库没有抽帧脚本；训练输入包是外部流程 | 规范要求固定 FPS/统一时间戳 | 通行做法，非标准 |
| 训练 | 仓库没有 4DGS 训练代码；`sequence_fit.py` 是拟合/转码，不是训练 | 规范要求固定点身份、禁止逐帧独立 3DGS | 4DGS 无统一训练/容器标准 |
| 逐帧 PLY | `sequence_fit.py` 检查必需列和点数；点序无法验证 | 规范要求点序/坐标一致 | 3DGS PLY 事实标准；点序是该 pipeline 约束 |
| 命名/文件夹 | 前端按文件夹分组，后端重命名 `frame_00001.ply` | 严格按动作文件夹/帧号 | 项目约定，4DV 使用 `<case>/NN.onnx` |
| 上传/预览/上墙 | 前端预检 + 后端门禁 + `fit=1&bbox` 预览 | 已实现 | 项目流程，非行业标准 |
| 成品墙 | 4DV/ Visionary/ Gracia/ GLB | 墙内 4DV 是渲染参考，不是 `/submit` 成品 | 4DV research-only；Gracia 非高斯 |

**所以“是否达到咱们制定标准规范”要分开回答：**

- **上传、转换、预览链路**：达到当前规范的多数可执行项；点序/世界坐标一致性仍靠训练方。
- **录制、抽帧、训练**：规范是外部交付要求，仓库没有自动验收证据，不能宣称已经达标。
- **行业标准**：3DGS PLY 和采集实践有行业基础；4DGS 没有行业标准，本规范不是行业标准。

### 3.1 供应商逐帧 PLY 契约的可靠性

| 验收项 | 能否自动 | 结论 |
|---|---|---|
| PLY 必备字段、SH 列数、点数相等、上传限制 | 能，部分已有 | 可以作为硬门禁 |
| 点序/点身份、是否逐帧重新居中 | 不能 | 训练方责任；需 `delivery.json`/点 ID/哈希和抽查 |
| 12 帧、24–48 帧、命名、时长 | 前端/规范可检查 | 可执行 |
| 与原 4D 训练的视觉效果一致 | 不能只靠格式保证 | `sequence_fit` 是运动拟合，不是原生 4D 容器 |
| 4 个独立快照能否变成 4D | 不能 | 没有点对应；只能静态展示 |

因此这份契约对“标准逐帧 3DGS PLY → 本地转码”是可靠的；对“保证原厂/原生 4DGS 画质和点身份”不可自动保证，必须加首批抽样验收和供应商声明。

## 4. 作品墙资产分类

默认作品墙目录 35 项（含 2 个完整档），实际卡片以页面筛选为准：

| 类别 | 数量 | 代表 | 能否作为本规范参考 |
|---|---:|---|---|
| 4DV 官方采集（engine） | 12 | new_jazz、cat、wedding、timtalk | **能参考渲染/时间分段/4D 观感**；不能参考录制/训练/文件夹命名 |
| 4DV 完整档（engine） | 2 | full-cat、full-newjazz | 参考全量点/画质上限；仍非逐帧 PLY 训练样本 |
| Visionary D-NeRF（engine） | 5 | mutant、trex、hook | 可参考 ONNX/渲染兼容；合成数据，不是真实采集 |
| Neural Avatar（engine） | 1 | avatar-0007_07 | 不是 4DGS，排除 |
| Gracia 原厂私有流（iframe） | 11 | Singer、KO、The Swing | `.mint` 非高斯、非本地源文件，排除 |
| GLB 网格（three） | 4（全量 15） | Fox、ToyCar | 网格不是 3DGS/4DGS，排除 |

### 4.1 墙内非参考源

```text
D:\HBuilderProjects\web4D\runtime\gracia\mint\ko.mint
D:\HBuilderProjects\web4D\runtime\gracia\mint\the-swing.mint
D:\HBuilderProjects\web4D\models\3DGS\compliant\glb\Fox.glb
D:\HBuilderProjects\web4D\models\4DGS\visionary\avatar-0007_07.onnx
```

- Gracia `.mint` 是私有神经体渲染容器，不是高斯，不能转成本项目的 Gaussian4D；
- GLB 是网格资产，不是 3DGS PLY；
- `avatar-0007_07` 是骨骼高斯 Avatar，不是自由视角 4DGS。

**结论：墙内没有一件作品是通过当前 `/submit` 逐帧 PLY 流程构建的，也没有一件作品能直接证明新规范的命名/点数一致/动作文件夹要求。** 墙内 4DV 资产是“已完成的渲染参考”，不是“训练交付样本”。

## 5. 可参考作品与源文件绝对路径

> 完整档试制与直接打开地址见 [4DGS完整档试制-v1.0.md](./4DGS完整档试制-v1.0.md)。

### 4.2 首选：4DV 真实 4DGS 全片序列

这些是墙内最值得看的真实 4D 资产。4DV 官方 demo，`research-only`，仅本机研究。

| 作品 | 全片清单 | 首段引擎文件 | 原始 4DV 素材 |
|---|---|---|---|
| new_jazz | `D:\HBuilderProjects\web4D\models\4DGS\sequences\newjazz.json` | `D:\HBuilderProjects\web4D\models\4DGS\sequences\newjazz\00.onnx` + `00.motion.bin` | `D:\HBuilderProjects\web4D\runtime\4dv\4dgs\demo\new_jazz\200w+sh2_v2\00.c.ply` |
| wedding | `D:\HBuilderProjects\web4D\models\4DGS\sequences\wedding.json` | `D:\HBuilderProjects\web4D\models\4DGS\sequences\wedding\00.onnx` + `00.motion.bin` | `D:\HBuilderProjects\web4D\runtime\4dv\4dgs\demo\wedding\200w+sh2_v2\00.c.ply` |
| cat | `D:\HBuilderProjects\web4D\models\4DGS\sequences\cat.json` | `D:\HBuilderProjects\web4D\models\4DGS\sequences\cat\00.onnx` + `00.motion.bin` | `D:\HBuilderProjects\web4D\runtime\4dv\4dgs\demo\cat\200w+sh2_v2\00.c.ply` |
| corgi | `D:\HBuilderProjects\web4D\models\4DGS\sequences\corgi.json` | `D:\HBuilderProjects\web4D\models\4DGS\sequences\corgi\00.onnx` + `00.motion.bin` | `D:\HBuilderProjects\web4D\runtime\4dv\4dgs\demo\corgi\200w+sh2\00.c.ply` |
| dance | `D:\HBuilderProjects\web4D\models\4DGS\sequences\dance.json` | `D:\HBuilderProjects\web4D\models\4DGS\sequences\dance\00.onnx` + `00.motion.bin` | `D:\HBuilderProjects\web4D\runtime\4dv\4dgs\demo\dance\200w+sh2\00.c.ply` |
| jazz | `D:\HBuilderProjects\web4D\models\4DGS\sequences\jazz.json` | `D:\HBuilderProjects\web4D\models\4DGS\sequences\jazz\00.onnx` + `00.motion.bin` | `D:\HBuilderProjects\web4D\runtime\4dv\4dgs\demo\jazz\200w+sh2\00.c.ply` |
| timtalk | `D:\HBuilderProjects\web4D\models\4DGS\sequences\timtalk.json` | `D:\HBuilderProjects\web4D\models\4DGS\sequences\timtalk\00.onnx` + `00.motion.bin` | `D:\HBuilderProjects\web4D\runtime\4dv\4dgs\demo\tim_talking\200w+sh2\00.c.ply` |
| timtalk_t1 | `D:\HBuilderProjects\web4D\models\4DGS\sequences\timtalkt1.json` | `D:\HBuilderProjects\web4D\models\4DGS\sequences\timtalkt1\00.onnx` + `00.motion.bin` | `D:\HBuilderProjects\web4D\runtime\4dv\4dgs\demo\timtalk_t1\00.c.ply` |
| dance_color | `D:\HBuilderProjects\web4D\models\4DGS\sequences\dancecolor.json` | `D:\HBuilderProjects\web4D\models\4DGS\sequences\dancecolor\00.onnx` + `00.motion.bin` | 原始 `.c.ply` 本机缺失；仅有 `runtime\4dv\4dgs\demo\dance_color\dance_color_2_settings.json` |

每段后接 `01/02/...`，命名规则是 `<case>/NN.onnx` + `<case>/NN.motion.bin`；这是“全片分段流式”命名，不是 `/submit` 的逐帧 `time_00000.ply` 命名。

### 4.3 单文件母版

| 作品 | 路径 | 参考价值 |
|---|---|---|
| rocket | `D:\HBuilderProjects\web4D\models\4DGS\masters\real4dgs-rocket-hq.onnx` | 34s 静态场景 + 官方相机轨迹；参考相机运动/取景，不是主体 4D 动作 |
| ysjf-sjg | `D:\HBuilderProjects\web4D\models\4DGS\masters\real4dgs-ysjfsjg-hq.onnx` | 单段 4.2s、800k 点；参考单文件 4D 体量，不是多动作命名 |
| shiku_dtwd | `D:\HBuilderProjects\web4D\models\4DGS\masters\real4dgs-shikudtwd-hq.onnx` | 单段 50.4s、800k 点；参考长时单段资产 |
| native4d-wedding | `D:\HBuilderProjects\web4D\models\4DGS\masters\native4d-wedding.onnx` + `.motion.bin` | 本项目 native4d 产物；参考最终 ONNX+motion 契约 |

rocket 原始 4DV 片段（静态场景 + 相机轨迹）：
`D:\HBuilderProjects\web4D\runtime\4dv\4dgs\demo\rocket\40w+sh0\02.c.ply`；
设置：`D:\HBuilderProjects\web4D\runtime\4dv\4dgs\demo\rocket\rocket_18_nosh_settings.json`。

### 4.4 建议查看顺序

1. `newjazz`：30s/6 段/SH2，体量适中，先看全片分段和 native4d 播放；
2. `wedding`：8s/2 段，最简单；
3. `cat`：50s/10 段，观察长时间流式；
4. `dancecolor`：73s/15 段、SH3，观察高画质/大分段；
5. `timtalk` / `timtalk_t1`：45.7s/10 段，人物说话动作；
6. `rocket`：只看相机轨迹，不要当主体运动样本；
7. `ysjf-sjg` / `shiku_dtwd`：单段 800k 点，观察单文件体量；
8. `wedding-static-100k.ply`：只看 3DGS PLY 字段，不看 4D。

### 4.5 Visionary（只参考渲染）

```text
D:\HBuilderProjects\web4D\models\4DGS\visionary\mutant.onnx
D:\HBuilderProjects\web4D\models\4DGS\visionary\hellwarrior.onnx
D:\HBuilderProjects\web4D\models\4DGS\visionary\trex.onnx
D:\HBuilderProjects\web4D\models\4DGS\visionary\hook.onnx
D:\HBuilderProjects\web4D\models\4DGS\visionary\standup.onnx
```

这些是 Visionary 官方 D-NeRF 合成动态场景，不是多机位实拍；不能作为录制/抽帧/训练标准的正例。

### 4.6 3DGS PLY 字段参考（非墙卡）

```text
D:\HBuilderProjects\web4D\models\3DGS\compliant\gaussian\wedding-static-100k.ply
D:\HBuilderProjects\web4D\models\3DGS\compliant\gaussian\sample-8points.ply
```

`wedding-static-100k.ply` 是 100k 点、SH2、binary little endian，可用来对照 PLY 字段；它不是 4D 动作，也不在作品墙。

### 4.7 反例

```text
D:\HBuilderProjects\web4D\models\4DGS\BrainStem\
```

16 个独立 OpenSplat 快照，点数 144677–172302 全部不同，混 S01/S02/S03/S06、24v/48v；不能按本规范直接做 4D 交付，只能作为“错误输入”的对照。

## 6. 结论与需要补的洞

- **对当前仓库**：上传/预检/转换/预览链路基本达到规范中“可执行”的部分；录制和训练部分没有代码强制，只是交付方必须遵守的外部流程。
- **对行业**：3DGS PLY/采集实践有行业基础；4DGS 容器与命名没有行业标准，本规范是内部 profile。
- **对墙内资产**：4DV 12 例是最佳渲染/时间分段参考；Visionary 仅渲染参考；Gracia/GLB/avatar 不是同一条管线；没有任何墙内作品能作为当前 `/submit` 命名和逐帧 PLY 流程的成品样本。
- **最需要明确标注的缺口**：
  1. 点序/同一点身份无法由代码验证，只能在训练导出端保证；
  2. PLY 的 SH 列一致性、NaN/Inf、逐帧统一坐标目前不是完整预检；
  3. 墙内 4DV 资产是 research-only，不能作为商用训练/参考素材；
  4. 本规范未来若要接近行业标准，需要补正式 schema/版本字段（类似 `.spz`/KHR 扩展），而不是只靠文件夹约定。
