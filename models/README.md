# models —— 全站模型资产唯一根目录

所有会被作品墙 / 播放器 / 资产实验室打开的高斯与网格资产、4DV/Gracia 源资产与提交状态都放在这里，**不再放进任何代码目录**。
`engine/public/models/{3DGS,4DGS}`、`runtime/4dv`、`runtime/gracia`、`runtime/submissions` 只是指向本目录的 Junction（兼容旧脚本/工具）；engine 只挂成品，不挂 sources/state。
唯一路径真源：`config/asset-paths.json`（Python/Node 两侧同一份，支持 `WEB4D_*` 环境变量覆盖）。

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
    submissions/             # 用户提交（Mode C 逐帧序列成品、sequence.json、海报/预览）
  sources/                   # 原厂源资产（2026-12-05 起统一到 models）
    4dv/                     # 4DV 官方 demo + viewer（/dv 挂载根）
    gracia/                  # Gracia 商店/流式资产 + 播放器（/gracia 挂载根）
  state/                     # 运行状态（备份 models 时一并带走）
    submissions/             # 提交 index.json + jobs（原 runtime/submissions）
    wall-visibility.json     # 作品墙显隐（config/ 里保留同 inode hardlink）
    asset-migration-20261205.json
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

- 本目录约 **28GB**（含 4DV/Gracia 源与提交状态），**不入库**（`.gitignore` 只放行本 README 与 `catalog.json`）。
- `sources/4dv`、`sources/gracia` 已整体迁入；`runtime/*` 仅保留兼容 junction，别再把新数据写回 runtime。
- 备份：运行 `scripts\backup-models.bat E:\backup\web4D`（或直接复制本目录），会一并带 1KB 的 `config/asset-paths.json`。
  换机恢复后先跑 `powershell -ExecutionPolicy Bypass -File scripts/relink-assets.ps1` 重建 junction，再跑
  `python verify/check_asset_paths.py --http` 验收。
- `frontend/public/previews`（旧悬浮预览，2.5MB）与 `runtime/reference`（参考资料）不在 models 内：
  前者可由 `tools/build_hover_previews.py` 再生成；后者不参与运行。
- `backend/models/` 是服务端推理权重（Depth Anything），不是展示资产。
