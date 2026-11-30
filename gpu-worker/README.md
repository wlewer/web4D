## 状态（先读）

- **是什么**：把 4DAnyone 等重推理从主 API 剥离的异步 GPU sidecar（提交任务→轮询→下载 video-matrix ZIP）。
- **默认不启动**：`start-4dgs.bat` 只起 5180/8001；本机没有 GPU 时后端 `WEB4D_GPU_WORKER_URL` 为空，4DAnyone 引擎不可用。
- **不是测试目录**：`tests/` 是它自己的验收；`dry_run=1` 只是无 GPU 时的控制面闭环模式，产物会被后端拒绝。
- **接入口**：后端 `WEB4D_GPU_WORKER_URL` + `WEB4D_GPU_WORKER_TOKEN`；端口 8010；硬件基线 RTX 4090 24GB。

> 定位/是否启用/商业角色：见 [`docs/gpu-worker定位与处置方案-v1.0.md`](../docs/gpu-worker定位与处置方案-v1.0.md)。
> 它不是 4DGS 生成器：产物是 **多视角视频矩阵**，不是 `.onnx/.4dgs` 高斯。

# Web4D GPU Worker

该服务把重推理收口为异步 HTTP 任务，避免 Web4D API 进程直接加载 4D 模型。

## 真实 GPU 环境（4DAnyone）

硬件基线（来自官方 [4DAnyone](https://github.com/ant-research/4DAnyone)）：

- 单卡 RTX 4090，峰值约 22 GB CUDA 显存
- 24 视角、24 帧/121 帧视频约 16 分钟（预处理 + 生成）
- 6 视角约 2–3 分钟
- 输入要求：单人、全身或半身、1080p 以上、竖屏 9:16、至少 121 帧、无大幅运镜
- 视角数必须是 6 的倍数；默认 full orbit 为 `start_yaw=0, yaw_span=360`

安装官方仓库和模型：

```bash
git clone https://github.com/ant-research/4DAnyone.git /opt/4DAnyone
cd /opt/4DAnyone
git submodule update --init third_party/GVHMR
conda create -n 4danyone python=3.11 -y
conda activate 4danyone
pip install -r requirements.txt
python scripts/download_model.py
# runtime video probing and encoding
apt-get update && apt-get install -y ffmpeg
```

启动 Worker：

```bash
cd gpu-worker
pip install -r requirements.txt
export WEB4D_WORKER_DRY_RUN=0
export WEB4D_WORKER_FOUR_D_ANYONE_ROOT=/opt/4DAnyone
export WEB4D_WORKER_PYTHON_BIN=/opt/conda/envs/4danyone/bin/python
export WEB4D_WORKER_AUTH_TOKEN='replace-with-a-long-random-token'
export WEB4D_WORKER_JOBS_ROOT=/data/web4d/jobs
uvicorn worker.main:app --host 0.0.0.0 --port 8010
```

后端配置：

```bash
export WEB4D_GPU_WORKER_URL=http://gpu-host:8010
export WEB4D_GPU_WORKER_TOKEN='replace-with-a-long-random-token'
```

## 本地 Dry-run

用于验证控制面、任务状态、资产下载和视频矩阵播放，不产生真实模型推理：

```bash
cd gpu-worker
export WEB4D_WORKER_DRY_RUN=1
uvicorn worker.main:app --host 127.0.0.1 --port 8010
```

Dry-run 会把 `frontend/public/demo/*.mp4` 循环复制成 N 路视角视频，manifest 中明确标记
`engine_meta.dry_run=true` 与 `runner=simulator`。后端默认拒绝 dry-run 产物；只有显式设置
`WEB4D_ALLOW_DRY_RUN_WORKER=true` 才允许本地控制面测试，不能被误认为真实 4DAnyone 输出。

## API

- `POST /v1/jobs`：multipart，`file` + JSON 字符串 `config`
- `GET /v1/jobs/{id}`：状态、进度、错误
- `GET /v1/jobs/{id}/artifact`：ZIP 资产包（manifest + views + cameras.json）
- `POST /v1/jobs/{id}/cancel`
- `GET /health`

> 当前 Worker 的任务状态在进程内保存，重启会丢失；生产部署应换成 Redis/DB 持久化队列，
> 并把单机 `asyncio` 队列替换为 Celery/ARQ + 多 GPU worker。

## 产物格式

```text
artifact.zip
├── manifest.json       # web4d-4dv v0.3, render_mode=video-matrix
├── cameras.json        # 4DAnyone 原始相机参数（若官方输出包含）
└── views/
    ├── 00.mp4
    ├── 01.mp4
    └── ...
```
