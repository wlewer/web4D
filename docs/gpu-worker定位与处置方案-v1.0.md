# gpu-worker 定位与处置方案 v1.0

> 2026-11-30 ｜ 回答：`gpu-worker/` 是干嘛的？以后怎么处理？
> 结论：它是 **4DAnyone 视频→多视角视频矩阵** 的可选 GPU sidecar，**不是 4DGS 生成器**，也不是测试目录；
> 当前默认不启动、前端无入口。建议**保留但冻结**，只在“客户自带原始视频、且要 多视角视频回放”时启用。

## 0. 一句话

| 问题 | 答案 |
|---|---|
| 是什么 | 把一段手机/相机视频，用 4DAnyone 生成 N 路环视视频（6 的倍数），产出 video-matrix ZIP |
| 是 4DGS 吗 | **不是**。输出是视频矩阵（2.5D/多视角视频），不是 `.onnx/.4dgs` 高斯资产 |
| 是测试目录吗 | 不是。`tests/` 是它自己的验收；`dry_run=1` 只是无 GPU 时的控制面模式 |
| 现在跑吗 | **不跑**。`start-4dgs.bat` 只起 5180/8001；后端 `WEB4D_GPU_WORKER_URL` 为空时不可用 |
| 有界面入口吗 | 无。前端 API client 还在，但菜单/页面入口已随 IA 精简移除 |
| 建议 | 保留代码与测试，冻结部署；不买 GPU、不做默认服务。触发条件见 §5 |

## 1. 它解决什么问题

4D 内容有两条完全不同的生产路线：

1. **真 4DGS**：多相机重建 → `.c.ply` → 解码/烘焙 → `ONNX + motion.bin` 或 `.4dgs`。
   这是当前引擎/作品墙的强项，但需要采集设备或已授权素材。
2. **视频→多视角视频**：单目视频 → 4DAnyone 生成环视视频矩阵。
   这是 `gpu-worker` 的路线：**不是高斯**，但能快速把一段普通视频变成可左右看的 多视角视频回放。

`gpu-worker` 只做第 2 条。它把重推理从主 API 剥离到独立 GPU 机器，避免 8001 进程加载 CUDA/模型。

## 2. 技术事实（代码可核）

| 项 | 值 |
|---|---|
| 框架/端口 | FastAPI，默认 `8010`（不随 dev-server 启动） |
| 鉴权 | `Authorization: Bearer <WEB4D_WORKER_AUTH_TOKEN>`；真实模式强制要求 |
| 输入 | `mp4/mov/webm/mkv`，默认上限 500MB；启动时校验容器头 |
| 参数 | `JobConfig`：`views`（1–48，4DAnyone 必须 6 的倍数）、`duration_sec≤60`、`fps≤60`、轨迹/半径/高度/seed |
| 任务 API | `POST /v1/jobs`（multipart：`file` + `config` JSON）→ 202；`GET /v1/jobs/{id}`；`POST /v1/jobs/{id}/cancel`；`GET /v1/jobs/{id}/artifact`（ZIP） |
| 健康 | `GET /health`：`dry_run`、`four_d_anyone_ready`、`max_views` |
| 真实 Runner | 调官方 `inference.py`，收集 `videos/*.mp4`、`cameras.json`、`metadata.json`，写 `manifest.json` 后打 ZIP |
| 产物契约 | `format=web4d-4dv`、`version=0.3`、`render_mode=video-matrix`、`views/view_details/cameras_file` |
| dry-run | 复制 `frontend/public/demo/*.mp4` 为 N 路视角；manifest 标 `dry_run=true`，后端默认拒绝 |
| 后端适配 | `RemoteGPUAdapter`：上传→轮询→下 ZIP→路径穿越/视图/相机/`dry_run` 校验 |
| 配置 | `WEB4D_GPU_WORKER_URL/TOKEN/TIMEOUT_SEC/POLL_SEC`；`WEB4D_ALLOW_DRY_RUN_WORKER` 仅本地测试 |
| 数据目录 | `runtime/gpu-jobs/`（已从 `gpu-worker/jobs` 迁出，gitignored） |
| 硬件 | 单卡 RTX 4090 24GB；官方口径 6 视角约 2–3 分钟，24 视角 24/121 帧约 16 分钟 |

自测（2026-11-30 实测通过）：

```bash
cd gpu-worker
../.venv/Scripts/python.exe tests/verify_worker.py       # dry-run 控制面 + ZIP + manifest
../.venv/Scripts/python.exe tests/verify_real_runner.py  # 伪官方仓库验证 6 路视频/相机契约
```

## 3. 当前接线状态（为什么说“半休眠”）

```
[前端 generation UI]  ← 已移除（api/client.ts 仍有方法，无页面调用）
        │ (原本)
        ▼
[backend /api/v1/generation/run] → RemoteGPUAdapter
        │  WEB4D_GPU_WORKER_URL 为空 ⇒ 4danyone 引擎 enabled=false
        ▼
[gpu-worker :8010] → /v1/jobs → artifact.zip(manifest+videos+cameras)
```

- `backend/app/api/v1/engines.py:42`：`4danyone` 的 `enabled` 取决于 `gpu_worker_url`，默认 `""`。
- `tools/dev-server.mjs` 的 `SERVICES` 只有 8001/5180，**不含 8010**。
- 前端 `runGeneration/listTasks` 无调用点（IA 精简后入口消失）。
- 结论：代码与契约完整，但**不在当前产品主路径上**；属于“可随时接回的能力”。

## 4. 与 4DGS 主引擎的关系（最容易误解的点）

| | 4DGS 主引擎（engine/） | gpu-worker |
|---|---|---|
| 产物 | ONNX/motion.bin/.4dgs 高斯 | 多视角 mp4 + 相机矩阵 |
| 播放 | WebGPU 高斯 splatting，可自由 6DoF | 视频矩阵（按视角切视频），不是高斯 |
| 交互 | 时间轴 + 自由环绕 + 字幕 | 视角切换/环视视频 |
| 商业价值 | 高（差异化、可嵌入） | 中（快速生成、但内容是视频） |
| 成本 | 客户端 GPU，无服务器渲染费 | 需要 24GB GPU 服务器，按任务排队 |

**不能**把 gpu-worker 的 ZIP 直接拖进 4DGS 主画布当高斯播；它是另一条产品线。若客户要“普通视频→可环视”，才用它。

## 5. 处置方案（建议 A）

| 方案 | 做法 | 成本 | 适用 |
|---|---|---|---|
| **A. 保留冻结（推荐）** | 代码/测试保留；不部署 8010；文档写清触发条件 | 0 | 当前以 4DGS SDK/项目交付为主 |
| B. 产品化 | 接回后端任务页 + GPU 主机 + 计费/队列/清理 | GPU 服务器 + 运维 | 客户明确要“视频→多视角视频”，且有版权 |
| C. 归档 | 移到 quarantine，保留 README | 0 | 12 个月内无此类需求 |

**启用触发条件（满足 2 条以上再投入）**
1. 客户提供**自有版权**原始视频，且明确不要高斯、只要环视视频；
2. 有可用的 24GB GPU 主机（或云 GPU 预算）；
3. 单项目报价能覆盖 GPU 机时 + 运维（按任务计价，不做免费试用）；
4. 官方 4DAnyone 许可证/商用条款已核对通过。

**启用时最小闭环**：GPU 主机起 `uvicorn worker.main:app --port 8010` → 后端配 `WEB4D_GPU_WORKER_URL/TOKEN` → 恢复一个“生成任务”页面 → 任务产物按项目存储、定期清理 `runtime/gpu-jobs`。

## 6. 运维与安全清单

- 只在内网/专线暴露 8010；必须设置长随机 token；不要与 5180/8001 同机公网。
- 上传大小与时长限制保持（500MB / 60s / 48 视角）；ZIP 解压沿用后端的路径穿越校验。
- `runtime/gpu-jobs` 定期清理；任务失败保留 `runner.log` 便于排障。
- dry-run 只允许本地测试；生产后端保持 `WEB4D_ALLOW_DRY_RUN_WORKER` 未设置。
- GPU 驱动/CUDA/PyTorch 与官方仓库版本锁定，升级前跑 `verify_real_runner.py`。

## 7. 一页结论

`gpu-worker` = **可选的内容生成 sidecar（视频→多视角视频）**，不是 4DGS 引擎，也不是测试目录。
当前主商业路径是“4DGS 播放/嵌入 SDK + 项目交付”，不需要它；把它保留为“客户自带视频”的加购能力即可，
不要为它先买 GPU、先做 UI。等 §5 的触发条件出现，再按本文的最小闭环接回。
