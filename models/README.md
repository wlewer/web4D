# models —— 全站模型资产唯一根目录

所有会被作品墙 / 播放器 / 资产实验室打开的高斯与网格资产都放在这里，**不再放进任何代码目录**。
`4dgs-viewer/public/models` 只是指向本目录的 Junction（兼容引擎独立 `npm run dev`）。

## 目录约定

```
models/
  3DGS/                      # 静态/骨骼网格：glTF 2.0（.glb），Three.js 渲染
    compliant/               # Khronos 官方样例（CC0/CC-BY）
      glb/  gaussian/  posters/  MANIFEST.json  ATTRIBUTION.json
  4DGS/                      # 真 4D 高斯：ONNX + motion.bin / .4dgs / 私有流
    masters/                 # 单文件母版：*.onnx + *.motion.bin + *.meta.json（real4dgs-* / native4d-* / web4d-4dgs）
    sequences/               # 全片分段流式：<case>/0N.onnx|0N.motion.bin + <case>.json 清单
    sequences/<case>/full/    # 独立完整档（作品墙有“完整”角标，不覆盖 hq/mq），见 docs/4DGS完整档试制-v1.0.md
    visionary/               # Visionary 官方 ONNX + assets.json + 海报
    container/               # 自有 .4dgs 单文件容器
    posters/                 # 4D 素材海报
```

命名规则（新增资产必须遵守）：

- 3D（网格/3DGS）：`models/3DGS/<来源>/<name>.glb`，海报同名 `.png`；在 `MANIFEST.json` 登记。
- 4DGS 母版：`models/4DGS/masters/<name>.onnx`，同名 `.motion.bin`（可选）、`.meta.json`（必需，写 `N`/`sh`/`duration`）。
- 4DGS 全片：`models/4DGS/sequences/<case>/00.onnx`、`00.motion.bin` …，清单 `<case>.json`
  （`v:1`，`segments[{start,dur,asset,motion}]`，段路径写相对 `sequences/` 的路径）。
- 手工上传：直接放进对应目录；4DGS 母版还要在 `backend` 目录表能扫到（`real4dgs` 按 `real4dgs-<slug>-hq.onnx` 命名）。

## URL 映射（:5180 单入口）

| 磁盘 | 运行时 URL |
|---|---|
| `models/3DGS/compliant/...` | `/engine/models/3DGS/compliant/...`（兼容旧 `/engine/models/compliant/...`） |
| `models/4DGS/masters/...` | `/engine/models/4DGS/masters/...`（兼容旧裸文件 `/engine/models/<name>.onnx`） |
| `models/4DGS/sequences/...` | `/engine/models/4DGS/sequences/...`（兼容旧 `/engine/models/sequences/...`） |
| `models/4DGS/visionary/...` | `/engine/models/4DGS/visionary/...` |
| `models/4DGS/container/...` | `/engine/models/4DGS/container/...`（旧 `/engine/models/4dgs/...`） |

兼容映射在 `frontend/vite/single-entry.ts::resolveModelPath`，新代码一律写新路径。

## 边界

- 本目录体积 >12GB，**不入库**（`.gitignore` 只放行本 README 与 `catalog.json`）。
- `4dv-local/`、`gracia-local/` 是原厂播放器/私有流运行时目录，**不迁入**本目录；它们通过 `/dv`、`/gracia` 挂载，格式与自研引擎不兼容。
- `backend/models/` 是服务端推理权重（Depth Anything），不是展示资产。
