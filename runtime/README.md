# runtime —— 本机运行时数据（不入库）

| 目录 | 内容 | 挂载/使用 |
|---|---|---|
| `4dv/` | 4DV 原厂播放器 + 下载的 `.c.ply`/demo 源（约 7GB） | `/dv` 由 :5180 托管 |
| `gracia/` | Gracia 原厂播放器、本地 mint、stream 分块（约 4GB） | `/gracia` 由 :5180 托管 |
| `reference/4D-Video-Demo/` | 第三方参考 demo（只读） | 不参与运行时 |

约定：
- 这些是**运行时/第三方**资产，不属于自研引擎；迁移到 web3D 时也不进引擎包。
- 自研 4DGS 资产一律放仓库根 `models/`（见 `models/README.md`）。
- 新下载内容请放进对应子目录，不要散落在仓库根。
