# 工程结构与 web3D 迁移方案 v1.0

> 2026-11-30 ｜ 目标：4D 仓库根目录可读、可维护；引擎可作为新渲染器并入 web3D（GPL-2.0 项目），
> 沿用其分支/门禁/引擎注册体系。**本文件只规划与验收，不改 web3D 任何代码。**

## 0. 结论

- 4D 仓库按「引擎 / 控制台 / 后端 / 运行时 / 模型 / 验证 / 文档」分层，根目录不再堆运行时与产物。
- 引擎可离线构建成 **54.3 MiB** 的 `dist-bundle`（13 文件 + manifest），base=`/app/web4d/`，
  与 web3D 现有 `backend/static/web4d/` 静态挂载契约一致；产物不含 12GB 模型。
- 迁移采用「先静态借壳、后适配器注册、再 API 合入」三步，任何一步都能用 web3D
  的 `render_config_snapshots`/分支回退，不影响现有 3D 渲染。

## 1. 4D 仓库目标结构（已落地）

```
web4D/
├─ engine/                  # 4D 引擎（WebGPU + ONNX Runtime），迁移时整包交付
│   ├─ src/                 # 渲染/资产/嵌入 SDK 源码
│   ├─ public/embed/        # 宿主 SDK（web4d-player.js + host.html，协议 v1）
│   ├─ dist-bundle/         # 构建产物（忽略），见 scripts/build-engine-bundle.mjs
│   └─ vite.config.ts       # 单入口 dev + WEB4D_BUNDLE=1 打包模式
├─ frontend/                # 控制台（React + Vite，单入口 :5180；不迁移）
├─ backend/                 # 开发期 FastAPI（真实资产目录/构建链；按需拆出 web4d.py）
├─ gpu-worker/              # 视频→多视角 GPU worker（独立服务）
├─ models/                  # 统一模型根（gitignored）：3DGS/ 与 4DGS/
├─ runtime/                 # 本机运行时（gitignored）：4dv/、gracia/、gpu-jobs/、reference/
├─ tools/                   # 维护型 CLI（转码/下载/海报）
├─ verify/                  # 门禁与取证脚本；运行产物统一进 verify/out（ignored）
├─ docs/                    # 规范与审计
├─ spec/                    # 容器/格式规范
├─ scripts/                 # 构建与发布（build-engine-bundle.mjs）
├─ start-4dgs.bat / docker-compose.yml / README* / CODEBUDDY.md
```

### 本轮调整（有据可查）

| 调整 | 原因 | 影响面 |
|---|---|---|
| `4dgs-viewer/` → `engine/` | 明确「可交付引擎」边界 | 71 个引用同步（vite 插件、后端、工具、门禁、文档） |
| `4dv-local/`、`gracia-local/`、`4D-Video-Demo/` → `runtime/` | 运行时/第三方数据不再与源码同级 | 56 个引用同步；`/dv`、`/gracia` URL 不变 |
| `gpu-worker/jobs/` → `runtime/gpu-jobs/` | 服务源码与运行数据分离 | `worker/config.py` 默认值 |
| `verify/` 596 → 217 项 | 截图/日志/npz/bak 共 2.7GB 移入 `verify/out/` | 无代码依赖；`check_4dv_new_cases` 单处路径更新 |
| 删除 `engine/dist`（837MB）、`.tmp-esbuild` | 陈旧构建缓存 | 可随时重建 |

门禁：`verify/run_quality_gates.sh`、`check_single_entry 11/11`、`check_asset_catalog`、
`check_host_ui 8/8`、`check_gracia_store_integration 43/43` 全绿；`/`、`/wall`、`/engine/assets-lab.html`、
`/engine/models/4DGS/sequences/cat.json`、`/dv/viewer/rocket`、`/gracia/` 均 200。

## 2. 引擎包契约（交付给 web3D 的最小单元）

命令：`node scripts/build-engine-bundle.mjs [--to <web3D>/backend/static/web4d-<version>]`

产物 `engine/dist-bundle/`：

| 文件 | 作用 |
|---|---|
| `index.html` + `assets/main-*.js` + `assets/ort-wasm-*.wasm` | 自研 4DGS 渲染器 |
| `assets-lab.html` + `assets/assetsLab-*.js` | 3DGS/GLB 实验室（Three.js） |
| `embed/web4d-player.js`、`embed/host.html` | 嵌入协议 v1（`<web4d-player>` / postMessage） |
| `manifest.json` | `version`、`commit`、`base`、`protocolVersion=1`、逐文件 sha256 |

约束：
- `publicDir=false`，**不含 `models/**`**；模型由宿主注入：
  - 推荐 `?asset=<绝对URL>&motion=…&seq=…&duration=…`（web3D 已有资产/引擎注入习惯）；
  - 或把 `models/` 单独发布到宿主静态目录（`/static-models/web4d/...`），并让清单 URL 指向它。
- `base=/app/web4d/` 固定；换版本目录时用 `WEB4D_VERSION`/`WEB4D_BASE` 覆盖，不要改源码。

## 3. 并入 web3D 的接缝（只读调研结论，2026-11-30）

| 层 | web3D 现状 | 4D 接入动作 |
|---|---|---|
| 静态挂载 | `backend/app/main.py:748` `/app` → `backend/static`（已存在 `static/web4d/`） | 把 `dist-bundle` 放到 `backend/static/web4d-<version>/`，viewer 路径 `/app/web4d-<version>/index.html` |
| 引擎注册 | `src/web-frontend/src/showcase/engine/EngineManager.ts:44` `KNOWN_ENGINES`、`:60` `FALLBACK_CHAIN`；适配器接口 `src/showcase/types/showcase.ts:29` | 新增 `Web4DEngineAdapter.ts`（实现 `EngineAdapter`），扩展 `EngineType` 联合类型并在工厂注册 |
| 路由/菜单 | 后端驱动 `App.tsx` catch-all；菜单 `admin/core/menu/registry.ts`；lab 入口 `labs/registry.ts:41` | 加 `page_component` + `render_engines` 行；不要改 `App.tsx` 硬路由 |
| 引擎表 | `backend/app/models/render_engine.py`（engine_key/version/commit/viewer_path） | seed 一行 `web4d` + `vX.Y.Z` + 提交号；`render_config_snapshots` 提供回滚 |
| API | `backend/app/main.py:419-553` 统一 `include_router`，前缀 `/api/v1/...` | 新增 `backend/app/api/v1/web4d.py`（资产清单/构建任务，可选），模型 `app/models/web4d.py` 并加入 `models/__init__.py` |
| 代理 | `src/web-frontend/vite.config.ts:105-166` 已代理 `/app`、`/static-models`、`/models` | 若新增 `/web4d-models`，需同步 vite 与 `backend/nginx/nginx.conf`；扩展名 `.onnx/.bin/.4dgs` 的 Range 必须显式放行 |
| 端口 | 固定 `5173`/`8000`；4D 引擎不得起自己的 dev 端口 | 只用静态路径与 iframe/adapter，沿用 web3D 的 5173/8000 |
| WebGPU | 已有 `WebGPUDetector`/`GPUTier`/`mobile-config` | 4D adapter 上报 tier；无 WebGPU 时走 iframe 预览或 2D 海报，不阻塞 3D |
| 许可 | web3D 为 GPL-2.0 | 引擎依赖 Apache-2.0（Visionary）/MIT/BSD，兼容 GPL；保留 `ATTRIBUTION.json` 与源码头 |

## 4. 迁移步骤（最稳、可回退）

**Phase 0 · 冻结与度量（4D 仓库）**
1. 锁定版本：`engine/package.json` version + git tag `web4d-stable-YYYYMMDD`；
2. `node scripts/build-engine-bundle.mjs` 产出 manifest（记录 commit/sha256）；
3. 在 web3D `dev` 拉分支 `dev-<author>-web4d`（遵循 `docs/09-规范标准/外部开发者功能提交与合并规范.md`）。

**Phase 1 · 静态借壳（零改 web3D 逻辑）**
4. 拷贝 bundle 到 `backend/static/web4d-<version>/`；
5. web3D 后台把某个菜单的 `render_engines.viewer_path` 指到该 `index.html`（或直接 iframe 预览）；
6. 验收：菜单能打开、WebGPU 初始化、`?asset=` 注入一个 4DV ONNX 能播放、控制台零 4xx。

**Phase 2 · 适配器注册（渲染器级）**
7. 新增 `Web4DEngineAdapter.ts`：`mount(container, scene)` 建 iframe + 协议握手；`dispose` 清理；
8. `EngineType` 加 `'web4d'`；`EngineManager` 工厂/回退链注册；
9. 用 2~3 个 4D 资产做 A/B：进入秒开（首段 <3s）、seek 生效、离开无 GPU 泄漏（对比 web3D 现有 liveCount 门禁）。

**Phase 3 · 数据与构建（可选）**
10. 4D 资产清单暴露到后端（复用 `models/catalog.json` 结构），模型文件放 `static-models/web4d/`；
11. 把「4DV 下载→ONNX/motion→清单」链做成离线任务（不放进 web3D 请求路径）；
12. nginx 放行 `.onnx/.bin/.4dgs` 的 Range 与 `Accept-Ranges`，验证大文件拖动。

**每阶段验收门**
- web3D：`npm run typecheck`、`npm run lint`、`npm run build`、相关 `guard:*`；
- 4D：`bash verify/run_quality_gates.sh` + 6 场景运行时审计；
- 回滚：删 `render_engines` 行或切回旧 `viewer_path`；引擎包按版本目录并存，不覆盖旧包。

## 5. 已知风险与对策

| 风险 | 对策 |
|---|---|
| 12GB 模型不能进 git | 只在宿主静态目录/对象存储发布；manifest 记录 sha256；4D 仓库 `models/` 保持 ignored |
| 大文件 Range 被 nginx/gzip 破坏 | nginx 对 `.onnx/.bin/.4dgs` 关闭 gzip 并放行 Range；4D 侧已有 206 门禁 |
| WebGPU 不可用（移动/旧浏览器） | adapter 先探测；降级到 iframe/海报，不让 3D 场景白屏 |
| 双时钟（宿主 vs 引擎） | 以宿主注入 `duration/window/seq` 为准；4D 已有 `?asset=&seq=` 契约与共享归一化 |
| GPL 合规 | 保留 Visionary/Apache-2.0 与 Khronos 署名；第三方 vendor 不复制进 web3D |
| 版本漂移 | bundle manifest（commit+sha256）+ `render_engines` 记录；4D 每次发布打 tag |

## 6. 当前不做的事

- 不改 web3D 任何文件（本轮只读调研）；
- 不把 4D 控制台/验证脚本搬进 web3D；
- 不把 `runtime/`（原厂播放器、私有流）交付给 web3D，它们是本机研究镜像。
