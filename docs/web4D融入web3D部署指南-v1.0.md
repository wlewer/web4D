# web4D 融入 web3D 部署指南 · 形态 B（v1.0 · 2026-11-16）

> 形态 B：web4D 引擎以**静态产物**形式托管进 web3D 现有 FastAPI `/app` 挂载——零新增端口、零 web3D 代码改动、零 web3D 进程入侵。与 supersplat 托管同构。
> 唯一真源：本文件。规范背景见 `docs/web4D插件化引擎规范-v1.0.md` §3。

---

## 一、当前部署状态（2026-11-16）

| 项 | 值 |
|---|---|
| 目标目录 | `D:/HBuilderProjects/web3D/backend/static/web4d/`（53 MB，已部署） |
| 未来 URL | `http://127.0.0.1:8000/app/web4d/`（主渲染器）· `/app/web4d/assets-lab.html`（资产实验室） |
| 状态 | **文件已就位，等待 web3D 后端重启一次**（见 §二） |

## 二、为什么需要重启一次（既有现状，非本次引入）

web3D `backend/app/main.py:612` 的挂载判断：

```python
static_dir = os.path.join(os.path.dirname(__file__), "..", "static")   # = backend/static/
if os.path.exists(static_dir): application.mount("/app", FixedMimeStaticFiles(...))
```

`backend/static/` 在本机**原本不存在**（文件只在部署机构建过），所以 2026-11-16 实测 `http://127.0.0.1:8000/app/*` 404（进程 PID 2792 启动时走了 else 分支）——**supersplat 托管在本机同样不通，这是 web3D 本机环境既有现状**。挂载判断只在启动时执行一次，因此创建目录后需重启后端：

```bash
cd D:/HBuilderProjects/web3D/backend
python -m uvicorn app.main:app --host 0.0.0.0 --port 8000
# 重启后验证：curl -I http://127.0.0.1:8000/app/web4d/index.html  → 200
```

重启是 web3D 侧的操作，由 web3D 使用者执行；web4D 不杀、不代管 web3D 进程。

## 三、部署内容（白名单，非全量）

`4dgs-viewer/dist` 全量 837MB（public 含 533MB 大模型），部署只挑核心：

| 内容 | 路径 | 体积 | 说明 |
|---|---|---|---|
| 构建产物 | `assets/` + 3 个 HTML | ~3 MB | 主渲染器 + 资产实验室 + embed 演示 |
| 合成演示模型 | `models/web4d-4dgs.onnx` | 11 MB | 默认 `?model=proc` 资产 |
| 转码演示模型 | `models/from-4dgs-demo.onnx` + motion.bin | 0.6 MB | |
| 合规资产库 | `models/compliant/`（15 GLB + 海报 + MANIFEST） | 19 MB | 实验室整库 |

**未部署（刻意）**：`real4dgs-rocket-hq.onnx`（339MB）、`real4dgs-wedding-hq.onnx`（170MB）等大模型——仓库体积敏感，宿主可通过 `?asset=` 注入 URL 指向任意可达地址；如需本机直连，手动拷贝对应 onnx 到 `static/web4d/models/` 即可（无需重启）。

## 四、构建与更新流程（web4D 侧）

```bash
cd 4dgs-viewer
# ① 子路径构建（--base 让构建资产引用带前缀；JS 内模型 URL 由 assetUrl() 感知 BASE_URL 自动跟随）
MSYS_NO_PATHCONV=1 TMP="D:\\HBuilderProjects\\web4D\\.tmp-esbuild" \
  TEMP="D:\\HBuilderProjects\\web4D\\.tmp-esbuild" \
  npx vite build --base=/app/web4d/
#    · MSYS_NO_PATHCONV=1：Git Bash 会把 /app/web4d/ 转成本机 Git 安装路径（实锤踩坑）
#    · TMP/TEMP：默认 %TEMP% 曾被锁导致 esbuild "Access is denied"（实锤踩坑）
# ② 白名单拷贝（assets/ + 3 html + models/{web4d-4dgs,from-4dgs-demo}.onnx + compliant/）
# ③ 校验：GLB declared==actual + 字节数一致（见 verify/probe_web4d_formb.cjs 前置逻辑）
```

更新文件**无需重启后端**（StaticFiles 每请求实时读目录）；只有挂载开关（目录创建/删除）需要重启。

## 五、验收探针与已知边界

- `verify/probe_web4d_formb.cjs`（9/9）：在模拟前缀下验主入口零 pageError、5 类关键资源 200、实验室整页（海报 img=15）、零 4xx/5xx、零外部域。**2026-11-16 实测通过**（用临时 junction `static/app/web4d` → `static/web4d` 模拟，验收后已删）。
- 已知边界：① 无头环境无 WebGPU，真实 splat 渲染需桌面 Chrome；② 上游 `DEFAULT_DUMMY_MODEL_URL`（`webgpu-context.ts` 的 `../../models/onnx_dummy.onnx`）在子路径部署下解析到 `/app/models/`（不存在）——dev 下同样 404 且有容错，属上游既有行为，**刻意不改上游文件**（遵守分层纪律），且默认资产走 `?model=proc` 不触发它。
- 部署布局易错点：compliant 在 `models/compliant/`（不是顶层）——首版拷错层级被预检当场抓出，正是探针存在的意义。

## 六、web3D 侧未来集成（形态 C 预留）

- 菜单接入：web3D 后台菜单数据驱动（nav_menus + componentRegistry），加一条「4D 引擎」指向 `/app/web4d/` 即可，零代码。
- 深度集成（相机同步/缩略图）：用 `4dgs-viewer/dist-sdk/web4d-sdk.esm.js`（协议 v1）+ `Web4DEngineAdapter`，见规范文档 §3 形态 C。
