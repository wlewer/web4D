# runtime —— 兼容层（真实数据已统一到 models）

> 2026-12-05 起：4DV/Gracia 源资产与提交状态已迁入 `models/`，本目录只保留兼容 junction 与少量非模型数据。

| 目录 | 内容 | 挂载/使用 |
|---|---|---|
| `4dv/` | **Junction → `models/sources/4dv`**（4DV 播放器 + demo 源） | `/dv` 由 :5180 托管 |
| `gracia/` | **Junction → `models/sources/gracia`**（播放器、mint、stream） | `/gracia` 由 :5180 托管 |
| `submissions/` | **Junction → `models/state/submissions`**（提交 index + jobs） | 后端提交 API |
| `reference/4D-Video-Demo/` | 第三方参考 demo（只读） | 不参与运行时 |
| `gpu-jobs/` | GPU 任务临时状态 | 不参与模型加载 |

约定：
- **不要再往 `runtime/` 写新模型/源资产**；统一写 `models/`（见 `models/README.md`）。
- 路径唯一真源 `config/asset-paths.json`；`runtime/*` 只是兼容旧脚本的链接。
- 换机/重新 clone 后运行 `powershell -ExecutionPolicy Bypass -File scripts/relink-assets.ps1` 重建链接。
- 备份只需 `models/` + `config/asset-paths.json`；`reference/` 与 `gpu-jobs/` 不属于模型资产。
