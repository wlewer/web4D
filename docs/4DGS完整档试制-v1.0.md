# 4DGS 完整档试制 v1.0

> 目标：不改现有网格档，单独构建 `cat` / `new_jazz` 的完整档，验证本地引擎能做到的完整 4DGS 观感。
> 结论：完整档已经生成，路径独立、可播放；但 4DV 原始资产是 `research-only`，仅本机研究对照。

## 1. 产出位置

```text
D:\HBuilderProjects\web4D\models\4DGS\sequences\cat\full\
D:\HBuilderProjects\web4D\models\4DGS\sequences\newjazz\full\
```

对应清单：

```text
D:\HBuilderProjects\web4D\models\4DGS\sequences\cat\full\manifest.json
D:\HBuilderProjects\web4D\models\4DGS\sequences\newjazz\full\manifest.json
```

现有网格卡仍加载 `sequences/cat/00.onnx`、`sequences/newjazz/00.onnx`，**没有被覆盖**；`full` 已作为独立卡片加入作品墙，标题和角标显示“完整”。

## 2. 实测数据

| 资产 | 原始 4DV 首段 | full 首段 | 首段 ONNX | 段数 | full 目录 |
|---|---:|---:|---:|---:|---:|
| cat | 2,180,933 点 | 1,952,038 点 | 290.4 MB | 10 | 3.1 GB |
| new_jazz | 849,414 点 | 675,978 点 | 100.6 MB | 6 | 642 MB |

说明：

- `cat/full`：时间窗内保留全部合法点，关闭 `max-scale` 过滤、关闭位置 p1–p99 裁剪、关闭 σT 截断；
- `newjazz/full`：保留全量点，但开启 `max-scale=0.05` 和 `sigma-max=0.6`，因为原始全量保留会把红/黑长条纹 splat 一起带出来；
- 两者都使用 `cov-floor=5.96e-8`，避免 fp16 协方差被 flush 成 0。

## 3. 直接查看 URL

本机单入口启动后打开：

### cat 完整档

```text
http://127.0.0.1:5180/engine/?asset=/engine/models/4DGS/sequences/cat/full/00.onnx&motion=/engine/models/4DGS/sequences/cat/full/00.motion.bin&duration=50&window=5&seq=/engine/models/4DGS/sequences/cat/full/manifest.json&orbit=0&name=cat-full&embed=1&selfplay=1&fit=1
```

### new_jazz 完整档

```text
http://127.0.0.1:5180/engine/?asset=/engine/models/4DGS/sequences/newjazz/full/00.onnx&motion=/engine/models/4DGS/sequences/newjazz/full/00.motion.bin&duration=30&window=5&seq=/engine/models/4DGS/sequences/newjazz/full/manifest.json&orbit=0&name=newjazz-full&embed=1&selfplay=1&fit=1
```

## 4. 观感对照

已截图：

```text
D:\HBuilderProjects\web4D\verify\out\tmp\full-cat.png
D:\HBuilderProjects\web4D\verify\out\tmp\full-newjazz.png
```

- `cat`：完整档主体、桌面和背景细节明显比 77.7 万网格档完整；毛色和桌面木纹更连续。
- `new_jazz`：完整点集比网格档更完整，但仍能看到暗部红/黑长条 splat；这是源资产里的大尺度/长时间窗 outlier，开启保护参数后已减少，但不能完全消除。
- 这说明：**本地完整档能证明“更多点确实能恢复细节”，也能证明“4DGS 画质不仅是点数问题”，还受 splat 尺度/时间窗/渲染器差异影响。**

## 5. 构建参数

cat 完整档：

```bash
python verify/build_4dv_sequence.py --case cat --tier full --n 0 \
  --max-scale 0 --sigma-max 1000000000 --opacity-gain 1 --no-clip-pos
```

new_jazz 完整档：

```bash
python verify/build_4dv_sequence.py --case new_jazz --tier full --n 0 \
  --max-scale 0.05 --sigma-max 0.6 --opacity-gain 1
```

构建脚本新增 `--tier full`：输出目录为 `sequences/<case>/full/`，清单的段路径相对清单目录，不与 `hq`/`mq` 覆盖。

## 6. 已知限制

1. **体积**：cat 单段约 290MB，10 段约 3.1GB；newjazz 约 100MB/段，6 段 642MB。8G 共享显存下不建议把 cat 全量常驻。
2. **加载**：实测 cat 第一段约 5.8s 完成，newjazz 约 1s；首段加载时间取决于磁盘和 ONNX Runtime WebGPU 初始化。
3. **画质不是原厂复刻**：4DV 原厂 viewer 有自己的 temporal tree、sorter 和 splat 管线；本地引擎是 Visionary/WebGPU 路径，不能逐像素一致。
4. **许可证**：4DV 资产 `research-only`，完整档同样只用于本机研究，不得商用或再分发。
5. **已进目录**：`full-cat` / `full-newjazz` 作为独立卡片置顶，卡片带“完整”角标；普通 80 万点卡仍保留，不会误覆盖。3.1GB 完整档点击加载较慢。

## 7. 下一步建议

- 先用 `cat` 完整档判断“本地完整 4DGS 是否值得保留”；
- 若目标是可上墙的高画质档，建议做 **1.2M / 1.6M / 全量** 三档 A/B，测 FPS、显存和首段加载；
- 不建议把所有案例都做全量：cat 10 段全量 3.1GB 只是单个案例；全站全量会迅速超过可用磁盘/显存预算。
