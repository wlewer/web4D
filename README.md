# Web4D

4D 高斯（4DGS）渲染器与体积视频播放器。目标是把一段重建好的 4D 场景做成「视频播放器」体验：**随意拖时间轴 seek、随意环绕视角，60fps 流畅**。

> 本仓库只提交**源码 / 配置 / 文档 / 脚本**。模型权重、视频、点云等大资产不入库（单文件常超 100MB），clone 后用命令重建，见「从仓库重建可运行环境」。

## 仓库结构（2026-11-30 统一）

```
engine/      4DGS 引擎（WebGPU + ONNX Runtime）+ 嵌入 SDK；交付物 = dist-bundle/
frontend/    控制台（React + Vite，单入口 :5180，开发宿主，不迁移）
backend/     开发期 FastAPI（资产目录/构建链）
gpu-worker/  可选 GPU 推理 sidecar（4DAnyone；默认不启动，非测试目录）
models/      统一资产根（3DGS/、4DGS/、sources/、state/，gitignored；备份只拷它 + config/）
runtime/     本机运行时（4dv/、gracia/、gpu-jobs/，gitignored）
tools/       维护型 CLI；verify/ 门禁与取证；docs/ 规范（容器规范在 docs/spec/）
scripts/     构建发布（build-engine-bundle.mjs）
```

引擎打包（给 web3D 用，不含 12GB 模型）：

```bash
node scripts/build-engine-bundle.mjs
# → engine/dist-bundle/ 54.3MiB，manifest.json 记录版本/commit/协议/sha256
```

根目录白名单与命名/生命周期规则见 [`docs/工程规范-目录边界与文件命名-v1.0.md`](docs/工程规范-目录边界与文件命名-v1.0.md)，
由 `python verify/check_repo_layout.py` 强制。迁移方案见 [`docs/工程结构与web3D迁移方案-v1.0.md`](docs/工程结构与web3D迁移方案-v1.0.md)。

商业与能力文档：

- [`docs/4DGS商业价值与落地路线-v1.0.md`](docs/4DGS商业价值与落地路线-v1.0.md) — 最大价值在 4D 播放/嵌入 SDK + 行业项目，3DGS 只做底座
- [`docs/商业化落地与引流内容规划-v1.0.md`](docs/商业化落地与引流内容规划-v1.0.md) — 0→1 试点报价、30 天 SOW、六条平台视频脚本、90 天日历
- [`docs/商业技术能力与实现方案-v1.0.md`](docs/商业技术能力与实现方案-v1.0.md) — 商业可用能力矩阵、P0/P1/P2 技术建设、MQ 31MB/60FPS 实测
- [`docs/4D资产提交与多动作上传-v1.0.md`](docs/4D资产提交与多动作上传-v1.0.md) — 逐帧 PLY→4DGS 提交页、多动作分组、API 与 web3D 映射
- [`docs/gpu-worker定位与处置方案-v1.0.md`](docs/gpu-worker定位与处置方案-v1.0.md) — 可选“视频→多视角视频” sidecar，默认冻结不部署
- [`docs/音频双语字幕方案-v1.0.md`](docs/音频双语字幕方案-v1.0.md) — 离线 ASR/翻译与播放器同步

---

## 一、两条主线

### 1. 4DGS 渲染器（当前主攻，`engine/`）

- **渲染内核**：基于开源 Visionary（Apache-2.0）的 WebGPU + onnxruntime-web 管线，逐文件改动与上游 commit 见 [`engine/src/UPSTREAM.md`](engine/src/UPSTREAM.md)。
- **自研部分**：资产接入层（4DV 私有 `.c.ply` 解码 → ONNX 契约）+ **原生 4D 的 GPU compute 时间求值**。
- **原生 4D 的意义**：不再是「每帧重跑一次 ONNX 推理」，而是把 `motion/muT/sigmaT` 一次性上传，shader 里算 `pos(t)=pos0+motion·(t−muT)`、门控 `w(t)=exp(−0.5(t−muT)²/σT²)`。
  - 每帧成本：**一个 16 字节 uniform**（原方案 46.4 MB/帧）
  - seek：改一个 float，下一帧生效

### 2. 视频 → 多视角（`backend/` + `gpu-worker/` + `frontend/`）

| 模式 | 引擎 | 硬件 | 说明 |
|---|---|---|---|
| CPU 2.5D 预览 | `cpu-preview` | CPU | OpenCV + Depth Anything V2 Small ONNX 分层视差；不是生成式 4D |
| GPU 真实多视角 | `4danyone` | NVIDIA 24GB+ | 4DAnyone 生成多视角视频，需要独立 GPU Worker |
| 测试占位 | `mock` | CPU | 仅回归测试，不用于效果验收 |

CPU 模式本机实测（i7-1360P / 无 NVIDIA GPU）：6 视角 48 帧约 4.2 秒；24 视角 192 帧约 7.1 秒。它是可交互预览，不是真正 4D 6DoF。

---

## 二、快速启动（单入口 · 两个端口）

```powershell
# 1) 依赖（两个前端各装一次）
cd engine; npm install   # postinstall 会把 onnxruntime 的 wasm 拷到 src/ort/
cd ../frontend;  npm install

# 2) 模型资产（不入库：`models/` 为本机数据；`runtime/` 只是兼容链接，见 models/README）

# 3) 一键起 2 个服务（单窗口，两行都"就绪"才算起来）
cd ..
start-4dgs.bat
```

> **只开一个窗口、只访问一个地址：`http://127.0.0.1:5180/`。**
> `tools/dev-server.mjs` 只起 `:8001`（FastAPI 内部 API）+ `:5180`（控制台），
> 日志按 `[8001]` / `[5180]` 前缀区分，Ctrl+C 一次全停，端口已被占用就复用而不是再起一份。
> `/engine`、`/dv`、`/gracia` 由 5180 进程内的 `frontend/vite/single-entry.ts`
> 托管（子 Vite 中间件 + 原厂静态目录响应层改写），**不再监听 3001 / 3002 / 3003 / 5174**；
> web3D 的 3001 / 5173 / 8000 一律不碰。唯一 vite 仍带 `--clearScreen false` 与 `--strictPort`。
>
> **bat 本身有两条硬约束**：必须 **CRLF 行尾 + 纯 ASCII**，否则双击闪退并打印
> `'5001'` / `'ly)'` 这类被切碎的残片命令。改动后跑
> `python verify/check_bat_lint.py`（29 项，含 10 条阴性对照，覆盖 bat / 启动器 / 端口表三层）。
> 常见问题与中文说明见 `README-START.txt`，架构与判据见 `docs/单入口端口治理-v1.0.md`。

| 地址（都在 5180 下） | 作用 |
|---|---|
| http://127.0.0.1:5180/ | **唯一对外入口**：作品墙 / 播放器 / 真实 4DGS 资产库 / 资料页 / 技术台账 |
| http://127.0.0.1:5180/engine/ | 自研 WebGPU 4DGS 引擎，`?model=<key>` 切资产（原 :3001） |
| http://127.0.0.1:5180/engine/assets-lab.html | 本地合规资产实验室：15 个 GLB 的海报网格 + 实时预览 + 当前模型徽标 + 动画 + 拍照 + 引擎与标准页签（独立 WebGL 画布，不占主画布） |
| http://127.0.0.1:5180/dv/ | 4DV 原厂播放器镜像（原 :3002） |
| http://127.0.0.1:5180/gracia/ | Gracia 原厂播放器镜像（私有高斯编码，原 :3003） |
| http://127.0.0.1:5180/api/v1/… | 经 5180 代理访问内部 `:8001`（web4D 自有后端，**绝不指 web3D 的 8000**） |

> 物理监听只有 **5180 + 8001** 两个端口，且都绑定 127.0.0.1；浏览器永远只访问 5180。
> 原厂页面里的硬编码根路径与外链遥测（PostHog / Sentry）在响应层收敛，磁盘镜像文件零改动，断网可用。

### 资产切换与朝向

```
/engine/?model=wedding4d     # 4DV 婚礼 · 原生 4D（GPU 求值）
/engine/?model=rocket        # 4DV 火箭 HQ
/engine/?fix=auto|none|rotx180|flipZ   # 坐标校正对照
```

侧栏「模型朝向 · 旋转工具」可一键切 ±180° 预设或按轴 ±90° 微调，用于把倒置/侧翻的资产转正（不同来源的资产坐标系不同）。

> **GLB / glTF 边界**：主画布是 4DGS 高斯渲染管线（`RenderLoop` 把模型当点云喂 splatting pass），不能渲染网格模型；请到 `/engine/assets-lab.html` 用独立 WebGL 画布测试。资产来源为 Khronos 官方 CC0 / CC-BY 样本，全部本地自包含、运行时零外网，`MANIFEST.json` 是唯一清单真源，CC-BY 资产展示时必须署名。详见 `docs/功能与操控性能审计-v1.0.md` §7.8。

### 引擎与标准（回答「咱们到底用哪个」）

| 链路 | 引擎 | 定位 |
|---|---|---|
| 主 4DGS 画布 | **自研 WebGPU + WGSL**（底子 Visionary / Apache-2.0，ONNX 契约） | 主线，`?model=hq` 40 万点 / `?model=rocket` 80 万点原生渲染 |
| iframe 借壳 | 4DV / Gracia 原厂播放器（`/dv` / `/gracia` 同源挂载） | 稳定兜底，Gracia 是神经体渲染、非高斯，诚实标注 |
| 网格资产实验室 | Three.js **WebGLRenderer** + GLTFLoader | 只测 glTF 2.0 网格，不进主画布 |
| 宿主前端 | React + Canvas 2D 双轴插值，代理 → :8001 | 编排层 |

**行业规范结论**：网格侧 **glTF 2.0 / Khronos 全链路**（GLB + KHR 扩展 + SPDX 许可）是唯一有正式标准背书的一层；4DGS 侧尚无官方标准格式，以 Visionary 的 ONNX 契约作事实标准做自研适配，**不能当成行业标准**。升级开源技术先动加载器 / 契约层、不动渲染核心，每步跑 `verify/` 全套与阴性对照，并保留 iframe 兜底。完整对照表在 `/engine/assets-lab.html` 的「引擎与标准」页签，后台 `/api/v1/modules` 也有同款台账（模块 `engine-stack-standard`）。

**海报**：15 张 480×360 PNG 由 `tools/snap_asset_posters.cjs` 对本地 GLB 逐个实拍，`compliant/posters/` 是真源、`frontend/public/models/compliant/posters/` 是 :5180 同源镜像（由 `tools/attach_posters.py` 同步）。零外链缩略图，断网可用。

### 各平台的模型怎么进来

`.4dgs` 容器的定位是「各平台 4DGS 产物的共同汇点」。保真等级分三档，**不支持就明确拒绝**（详见 `docs/spec/4dgs-container-v0.1.md` §7.1）：

| 来源 | 命令 | 等级 |
|---|---|---|
| FreeTimeGS `.ftgs.ply` v1 | `python tools\4dgs\ftgs_ply.py import a.ftgs.ply -o a.4dgs --duration 8` | **L0 零损失**（往返逐位相同） |
| 4DGaussians / 4DGT / Instant4D 逐帧 PLY | `python tools\4dgs\sequence_fit.py fit --dir out\gaussian_pertimestamp --duration 4 -o a.4dgs` | **L1 拟合**（帧间隔须 ≲ σT，否则 σT 不可辨识） |
| 4DV `.c.ply` | `python verify\decode_4dv_ply.py …` | L0 |
| Gracia `.mint`（rigel 神经体渲染） | — | **L2 不支持**，不是高斯 |

容器也能反向导出回 `.ftgs.ply`（`ftgs_ply.py export`），便于与 FreeTimeGS 生态互通；
以及导出 **TSOG v1**（`tsog_export.py export`）——那是目前**唯一有 MUST 条款文本**的
4D 高斯播放规范，ZIP + 无损 WebP + codebook 量化，**必然有损但能被第三方播放器直接打开**：

| 方向 | 命令 | 结果 |
|---|---|---|
| `.4dgs → .tsog`（分发） | `python tools\4dgs\tsog_export.py export a.4dgs -o a.tsog --duration 11` | 婚礼 400k **19.25 MB → 8.11 MB**；官方 `validate-tsog.mjs --require-profile` **PASS** |

> **母版 / 分发两层**：`.4dgs` 无损、可做逐位判据，用来 authoring 和验收；`.tsog`/`.ftgs.ply`
> 有损但小巧、有生态，用来分发。不要把母版当分发格式（太大），也不要把分发格式当母版
> （量化不可逆）。

**跨引擎读通是被验证过的，不是声称的**：`verify/check_ftgs_official_player.mjs` 直接
`import` FreeTimeGS 仓库自带的官方解析器（`player/src/ftgs.js`，纯 ES module，不需构建、
不需 GPU）来读我们导出的文件，再与容器解码逐点比。这条判据抓出过一个**画面级缺陷**：
导出时照抄 `min_duration 0.02`，把 79.6% 的点时间窗抬宽 4.85 倍，导致「该灭的点一直亮」
（`max|Δα| = 0.997`），而自身闭环全绿。修法与完整分析见 `spec/` §6.4。

### 作为插件嵌入其它系统（v0.9.7 新增）

播放器可以当成一个**插件**放进任何第三方系统，宿主不需要改我们的源码、也不要把资产搬进本仓库：

```html
<!-- 最省事：一个标签（Shadow DOM 隔离，宿主样式污染不进来） -->
<script type="module">
  import { defineWeb4DPlayer } from 'https://your-cdn/web4d-player.js';
  defineWeb4DPlayer();
</script>
<web4d-player src="/api/assets/wedding.4dgs" duration="11" controls autoplay
              style="height:480px"></web4d-player>
```

```ts
// 要完整控制权：SDK（37.1 KB / 零依赖 / 可跨域）
import { Web4DPlayer } from 'web4d-player';
const player = await Web4DPlayer.create({
  container: document.querySelector('#stage'),
  viewerUrl: 'https://viewer.example.com/',
  asset: { main: '/api/assets/wedding.4dgs', duration: 11 },
});
await player.seek(0.5);        // 命令 Promise 化：有回执、有超时、有错误码
player.play();                 // 时间权威在宿主，可与页面其它内容对齐
```

资产由宿主注入（`?asset=&motion=&duration=`），所以同一个播放器部署能给任意系统用：

```powershell
npm --prefix engine run build:sdk   # → engine/dist-sdk/web4d-player.js
```

| 档位 | 形态 | 适合 |
|---|---|---|
| S0 | `<iframe src="…?embed=1&asset=…">` | 任何后台 / CMS |
| S1 | `<web4d-player>` | 非前端团队、低代码、官网 |
| S2 | `Web4DPlayer` SDK | Vue/React/Next/uni-app |
| S3 | 直接说协议（`./protocol` 导出校验函数） | 微前端基座、不能引第三方 JS 的环境 |

协议契约（消息表 / 回执义务 / 状态机 / 错误码 / origin 白名单）、以及「插件化之后项目独特性
落在哪一层」的分析，见 [`docs/4DGS插件化与宿主嵌入-v1.0.md`](docs/4DGS插件化与宿主嵌入-v1.0.md)。

### 品牌水印：资产与播放器带同一枚指纹（v0.9.10 新增）

我们的东西一旦发出去（给客户 / 上第三方平台 / 被二次分发），就要能回答「这份文件出自哪」。
所以指纹落在**四个地方，逐字相同**：

| 落点 | 形式 | 谁来看 |
|---|---|---|
| `.4dgs` 容器 | `BRND` section（UTF-8 JSON，含 `bind` 内容绑定） | 任何读容器的工具 |
| `.ftgs.ply` 导出 | 头注释 `comment web4d_brand <hex>` | PLY 生态（一律忽略注释，零风险） |
| 嵌入协议 | `capabilities.brand` | 宿主可断言连的是谁的播放器 |
| SDK 产物 | 文件头 banner + 导出的 `BRAND_ID` 常量 | 拿到 `web4d-player.js` 的人 |

```bash
# 查一份文件是谁产的（--expect 不符、或水印绑定失配 → 退出码 1）
python tools\4dgs\4dgs_ref.py brand a.4dgs --json
python tools\4dgs\4dgs_ref.py brand a.4dgs --expect d642a93e514ebf10b22d8d920cbc934d
```

`bind` 是「除 `BRND` 外所有 section 的 `fourcc + crc32` 的 CRC32」，所以水印**不能搬到别的
资产上**（会失配），改了内容却没重算也会暴露。但要清楚它**不是防伪**：算法公开、无密钥，
任何人都能伪造。它的价值是溯源与统计，不是授权——真要防伪得上非对称签名（规范里 `sig` 键
已预留）。完整边界见 `docs/spec/4dgs-container-v0.1.md` §5.3.4。

---

## 三、从仓库重建可运行环境

仓库不含大资产。按需重建：

```powershell
# Python 侧依赖
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt

# 深度模型（CPU 预览用）
cd backend
..\.venv\Scripts\python.exe scripts\download_depth_model.py
```

模型资产（需要自备 4DV `.c.ply` 源，放进 `models/sources/4dv/4dgs/demo/`）：

```powershell
# .c.ply → npz（解码私有格式）
.venv\Scripts\python.exe verify\decode_4dv_ply.py --help

# npz → ONNX 静态基准 + motion.bin 运动学（原生 4D）
.venv\Scripts\python.exe verify\make_real4dgs_onnx.py `
  --npz verify\real4dgs-wedding-full.npz `
  --out models\4DGS\masters\native4d-wedding.onnx `
  --motion-out models\4DGS\masters\native4d-wedding.motion.bin `
  --native4d --n 400000 --span 11 --sigma-clamp 0.02 --opacity-gain 1.6 --dt-clamp 4

# 无 GPU 时离线验证朝向/完整性
.venv\Scripts\python.exe verify\render_onnx_preview.py `
  --onnx models\4DGS\masters\native4d-wedding.onnx --out verify\check.png
```

---

## 四、开源合规边界

完整台账见 [`vendors/NOTICE`](vendors/NOTICE)，上游跟踪见 [`engine/src/UPSTREAM.md`](engine/src/UPSTREAM.md)。

| 依赖 | 许可 | 能否进产品 |
|---|---|---|
| Visionary（渲染内核） | Apache-2.0 | ✅ 保留声明即可 |
| Spark | MIT | ✅ |
| 4DGaussians | Apache-2.0 | ✅ |
| **FreeTimeGS** | **AGPL-3.0** | ⚠️ 强传染，**禁止拷代码进产品** |
| **4DGT** | **CC BY-NC 4.0** | ❌ 禁商用，不得使用 |

`vendors/` 下的第三方仓库**不随本仓库分发**，需要时自行 clone。检查脚本：

```powershell
cd engine
node scripts/check-upstream.mjs   # 上游落后多少 commit / 我们改了哪些文件 / AGPL 红线自检
```

---

## 五、仓库结构

与文首「仓库结构」一致；本轮已把运行时数据统一进 `models/{sources,state}`、`runtime/` 仅保留兼容链接、
引擎目录改名 `engine/`。第三方参照克隆仍放 `vendors/`（不入库，仅 NOTICE 台账入库）。

关键文档：

- `docs/spec/4dgs-container-v0.1.md` — **`.4dgs` 容器规范**（字节布局、时间语义、与 SPZ v4 / glTF 的关系、一致性判据）
- `docs/4DGS渲染器技术路线与标准方案-v1.0.md` — 标准现状、路线选型、分阶段方案与验收判据
- `docs/4DGS研究格式-v1.0.md` — 三种格式位布局、ONNX 契约、映射表
- `docs/4DGS渲染源接线与宿主桥接-v2.1.md` — 渲染源注册、宿主桥接、坐标系排查

---

## 六、验证

```powershell
# 前端类型
cd frontend && npm run typecheck

# 引擎类型 + 坐标/矩阵自检
cd ..\engine && npx tsc --noEmit
cd .. && node verify\check_rotation_math.mjs

# 原生 4D 求值正确性（CPU 复现 GPU 公式，含阴性对照）
.venv\Scripts\python.exe verify\check_native4d.py `
  --onnx models\4DGS\masters\native4d-wedding.onnx `
  --motion models\4DGS\masters\native4d-wedding.motion.bin `
  --duration 11 --times 0,2,4,6,8,11

# .4dgs 容器：打包 + 13 项判据 + 7 项阴性对照
.venv\Scripts\python.exe verify\check_4dgs_container.py `
  --onnx models\4DGS\masters\native4d-wedding.onnx `
  --motion models\4DGS\masters\native4d-wedding.motion.bin

# .4dgs 容器：Python ↔ TypeScript 双实现对照（依赖上一步的摘要）
node verify\check_4dgs_ts.mjs

# 跨平台导入：.ftgs.ply 直映 + 逐帧序列拟合 + 帧数扫描 + 阴性对照
.venv\Scripts\python.exe verify\check_platform_import.py

# 跨引擎读通：用 FreeTimeGS 官方解析器读我们的产物（含 min_duration 阴性对照）
.venv\Scripts\python.exe tools\4dgs\ftgs_ply.py export `
  verify\out\native4d-wedding.4dgs -o verify\out\platform\wedding.ftgs.ply
node verify\check_ftgs_official_player.mjs --duration 11

# TSOG v1 导出 + 官方 CLI 校验 + 规范公式数值比对 + 5 项阴性对照
.venv\Scripts\python.exe tools\4dgs\tsog_export.py export `
  verify\out\native4d-wedding.4dgs -o verify\out\tsog\wedding.tsog --duration 11
.venv\Scripts\python.exe verify\check_tsog_export.py `
  --4dgs verify\out\native4d-wedding.4dgs `
  --tsog verify\out\tsog\wedding.tsog --duration 11

# 容器 CLI：查看/转换
.venv\Scripts\python.exe tools\4dgs\4dgs_ref.py verify verify\out\native4d-wedding.4dgs
.venv\Scripts\python.exe tools\4dgs\4dgs_ref.py motionbin verify\out\native4d-wedding.4dgs out.motion.bin
```

### 插件嵌入（不需要 GPU / 不需要模型）

```powershell
# 协议层：54 项判据（字面量夹具 + 拒绝矩阵 + 回执义务表 + 数值口径 + 阴性对照）
node verify\check_embed_protocol.mjs

# 运行时：37 项判据（真 iframe / 真 postMessage / 真 Shadow DOM）
#   自动拉起 vite dev；--headed 可看画面
#   含 4 条阴性对照：不 ack → E_TIMEOUT、版本 +1 → E_VERSION、不握手 → E_TIMEOUT、
#   无 GPU → E_NO_WEBGPU；以及 origin 白名单的「0 条回包 vs 有回包」成对判据
node verify\check_embed_runtime.mjs
```

### 品牌水印（容器 + 跨实现 + 分发面）

```powershell
# 50 项判据：四处指纹一致 / 往返 / 确定性 / 零渲染影响 /
#   TS 独立实现算同一个 bind / CLI 退出码 / 8 项阴性对照
.venv\Scripts\python.exe verify\check_brand_watermark.py
```

后端与 GPU Worker 的测试见 `backend/tests`、`gpu-worker/tests`。

---

## 七、边界与已知限制

- **4DGS 格式无统一国际标准，但已有社区规范文本**：3DGS 已有 `.ply`/`.spz`/`.sog`/`KHR_gaussian_splatting`；4DGS 无 ISO/MPEG 级标准，各家私有容器互不兼容。但 **TSOG v1**（OpsiClear-4DGS 独立维护，Apache-2.0，2026-10-12 发布 1.0.0，带 MUST 条款）已在用**与本文档相同的时间模型**（`pos+velocity·(t−center)`、`alpha·exp(−0.5(dt/σ)²)`），只是编码为无损 WebP + codebook 量化（有损分发）。因此本仓库的 `.4dgs` v0.1（`spec/`）定位为**母版/authoring 格式**，TSOG 为**分发格式**，且 `tsog_export.py` 已能把母版输出成通过官方校验器的 `.tsog`。不自称标准——标准要靠被采用。
- **`.4dgs` 尚未接通渲染器**：TS 解码器（`engine/src/io/4dgs_container.ts`）已能读通，但引擎仍走「ONNX 静态基准 + motion.bin」两件套；改为单文件 `.4dgs` 需给 `PointCloud` 加外部属性缓冲入口，属核心路径改动。
- **当前支持的资产来源**：4DV `.c.ply`（真实）。Gracia `.mint` 是神经体渲染（rigel v4），**无法转成高斯**，只能 iframe 内嵌原厂播放器。
- **无骨骼动画**：4DGS 是显式高斯基元，没有网格/骨骼/蒙皮，three.js `SkinnedMesh`、Mixamo 无法驱动它。动态语义来自逐点运动 + 时间门控。
- **坐标系因来源而异**：不同资产可能是 Y-up / Y-down / OpenCV 系，需用朝向工具校正。
- **GPU 模式**需要真实 NVIDIA GPU 和 4DAnyone 权重。
- **插件嵌入的已知边界**：`snapshot` 只在「取不到就报 `E_SNAPSHOT_BLANK`」这条路径上验过，取到真图要在目标机型真跑；同页多实例（每实例一个 WebGPU device）未压测，建议 ≤2；不给 `?hostOrigin=` 时播放器会以 `originPolicy:'open'` 兜底（并在 `capabilities` 里如实上报），生产接入请走 SDK。
