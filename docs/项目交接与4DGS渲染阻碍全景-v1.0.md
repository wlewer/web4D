# web4D 项目交接与 4DGS 渲染阻碍全景（v1.0）

> **给下一个 agent 的接手文档**。目标：读完这一份就能熟悉项目、知道主线开源是谁、当前卡在哪、下一步怎么走。
> 取证时间：2026-11-18 10:24 · 版本 `4dgs-viewer/package.json` v0.9.36 · 端口 :5180(PID 2188) + :8001(PID 17556)
> 原则：本文只写**已取证事实**；判断与推测明确标注。所有"唯一真源"指向具体文件，冲突时以真源为准。

---

## 0. 30 秒摘要

| 问题 | 答案 |
|---|---|
| 项目目标 | 浏览器里自由拖拽（视角轴 × 时间轴）的 4D 影像；用软件/生成式 AI 替代物理相机阵列 |
| 自研渲染主线开源是谁 | **Visionary**（`Visionary-Laboratory/visionary`，Apache-2.0，**引擎 99% 代码来源**，锚点 commit `76a2b93`）；Spark(MIT) 是 WebGL 侧参考，未进主线 |
| 现在能渲染真 4DGS 吗 | **能**，4 个 4DV 高清资产已从 `.c.ply` 逐点解码转 ONNX，自研 WebGPU 引擎原生渲染（`?model=hq/cat/timetalk/rocket`） |
| 最大渲染阻碍 | **高阶球谐全 0**（只有 0 阶漫反射，画面平）+ **从未做过桌面 WebGPU 真机视觉终验** |
| 当前版本 | v0.9.36 · 静态 18/18 · 运行时 24/24 · embed 56/56 · 上游护栏未录 0 条 |
| 绝对不能做 | 抢 web3D 端口 / 抓 Fab / 抓 Gracia store / 把 mint v6 冒称真 4DGS / 改 web3D 代码 |

---

## 1. 项目定位与两条路线（战略，用户已拍板）

**唯一真源**：`CODEBUDDY.md` + `.workbuddy/memory/MEMORY.md`

- **路线 A（一期·免训练）**：单目视频 → FreeOrbit4D 重拍多视角 → `.4dv` 封装 → 播放器 view×time 双轴插值。核显可跑，已验证。
- **路线 B（二期·4DGS）**：多视角 → FreeTimeGS 训练真 4D 高斯，真 6DoF。需 CloudGPU，本机核显禁跑。

**两条渲染链路并存（不可破坏）**：
1. **iframe 借壳**（稳定兜底）：4DV / Gracia 原厂播放器经 `Player.tsx` `kind:"embed"` 内嵌。`/dv` `/gracia` 同源挂载。**不许破坏**。
2. **自研 WebGPU 引擎**（突破方向）：`/engine/`，目标是原生高质量渲染真实 4DGS，真·深度内嵌受 Player 双轴时钟驱动。**当前主线**。

用户 2026-11-16 明确："先不融合 web3D、更迭 web4D 自己"。插件化能力已具备但冻结，见 §7。

---

## 2. 自研渲染引擎：开源底子与主线的精确回答

### 2.1 主线 = Visionary（Apache-2.0）

**唯一真源**：`4dgs-viewer/src/UPSTREAM.md`

| 项 | 值 |
|---|---|
| 上游 | `https://github.com/Visionary-Laboratory/visionary`（534★，Apache-2.0） |
| 锚定 commit | `76a2b93`（2026-10-15） |
| 本地参考 | `vendors/Visionary/`（**只读，不参与构建**） |
| 导入方式 | **源码拷贝** `vendors/Visionary/src` → `4dgs-viewer/src`，不是 npm 依赖（上游未发包 + 我们要改时间维度） |
| 代码占比 | `4dgs-viewer/src` 99% 来自 Visionary |
| 契约 | `gaussian_f16[N,10]` + `color_sh[N,48]` + `num_points`，WebGPU + ONNX Runtime Web |

**我们改了什么**（17 条差异全部**附加式**，未改写上游既有逻辑）：
- 新增 `web4d-boot.ts`：资产注册表、相机预设、自动环绕、坐标校正、embed 桥接、原生 4D 挂载
- 改 `preprocess.wgsl`：加 `Time4D` struct + `gaussian_motion` storage + `uTime4D` uniform + `eval_time4d()`
- 新增 `io/4dgs_container.ts` + `four_dgs_loader.ts`：自有 `.4dgs` 容器
- 新增 `embed/`（插件协议）、`assets-lab/`（网格实验室）
- **护栏**：`bash scripts/diff-upstream.sh` → 当前"差异 15 条 / 未录 0 条"[OK]

### 2.2 其它开源库的角色（别混）

**唯一真源**：`vendors/SOURCES.md`

| 库 | 许可 | 在本项目的角色 |
|---|---|---|
| **Visionary** | Apache-2.0 | ✅ **渲染主线**，WebGPU 引擎底子 |
| **Spark** | MIT | WebGL 动态高斯参考；web3D Showcase 用它，**我们未引入主线** |
| 4DGaussians | Apache-2.0 | 训练基准参考（CVPR'24），可改可发 |
| FreeTimeGS | **AGPL-3.0** | 路线 B 训练引擎候选，**强传染：只读语义，禁止拷贝进 src** |
| 4DGT | **CC BY-NC** | Meta 前馈式参考，**禁商用，禁止拷贝** |
| Instant4D | 未声明许可 | 分钟级单目训练参考，仅学习 |

提交前自检：`grep -rn "freetime\|FreeTimeGsVanilla\|4DGT" 4dgs-viewer/src frontend/src` 必须为空。

**行业标准现状**：4DGS **没有官方标准格式**；我们用 Visionary ONNX 契约作事实标准。网格侧 glTF 2.0 / Khronos 是唯一有正式规范背书的一层，是资产库对齐基准。

---

## 3. 当前真实资产（2026-11-18 实测）

### 3.1 真 4DGS（可实证，自研引擎可渲染）

**唯一真源**：`docs/4DV高清档升级记录-v1.0.md`

从 4DV 官方 `.c.ply` 逐点解码（pos/quat/scale/RGBA/motion/μt/σT 七字段）转 ONNX：

| model key | ONNX | 点数 | 时长 | 数据源 |
|---|---|---:|---:|---|
| `hq` | real4dgs-wedding-hq.onnx | 800,000 | 11s | 200w+sh2 高清（源 1,789,808 点） |
| `cat` | real4dgs-cat-hq.onnx | 800,000 | 50s | 200w+sh2 高清（源 2,180,933 点，运动 79.8%） |
| `timetalk` | real4dgs-timtalk-hq.onnx | 800,000 | 45.7s | 200w+sh2 高清（源 2,340,420 点，运动 81.7%） |
| `rocket` | real4dgs-rocket-hq.onnx | 425,960 | 34s | 80w+sh3 高清（源 694,813 点，`--zero-motion`，相机轨迹主导） |

另有降级对照 `real`/`strict`、合成 `proc`、原生 4D `wedding4d`、`.4dgs` 容器 `c4d`。

**Player 下拉（7 项）**：hq / cat / timtalk / rocket / real / strict / proc。**缺口**：wedding4d、c4d 只在作品墙，不在 Player 下拉。

### 3.2 资产缺口

- **4DV 官方 12 案例，只 4 个完整**（wedding/rocket/cat/timtalk，标清+高清都齐）。**8 个未下**：new_jazz / corgi / dance_color / dance / jazz / ysjf-sjg / shiku_dtwd / timtalk_t1。补下命令：`4dv-local/tools/fetch_demo_cases.py --cases new_jazz dance dance_color --quality hq`（Range 分片 + `.part` 续传）。
- **Gracia 5 个公开 demo** 全下（2.49GB / 215 chunk），但 `mint v6 / rigel v4` 老格式，**解不出 pos/motion/σT，不能进自研引擎**。唯一真源 `docs/Gracia商店资产取证-v1.0.md`。
- **静态 3DGS**：只有 8 点合成样本，无真实采集案例。
- **GLB 15 个**（Khronos CC0/CC-BY），只在 `/engine/assets-lab.html` 的 Three.js WebGL 渲染，**不进主画布**。
- 音频：rocket / wedding / timtalk 有官方 wav（timetalk 本轮补下），cat 官方无音频。

---

## 4. 渲染阻碍全景（核心章节，按影响力排序）

### P0-A · 高阶球谐全 0 → 0 阶漫反射（画质"平"的根因）

**已取证，可修但需格式逆向**：
- 引擎契约 `color_sh[N,48]` 支持 3 阶 SH（`4dgs-viewer/src/point_cloud/dynamic_point_cloud.ts:32-38`、`src/shaders/preprocess.wgsl` 有 SH_C1/C2 计算）。
- 但 `verify/make_real4dgs_onnx.py:158-163`：`color = np.zeros((N,48))`，**只填 DC 前 3 项**，高阶 3~47 全 0。
- 结果：只有视角无关的漫反射，没有高光/视角相关色变 → 画面必然"不真实"。
- 根因在数据源：4DV `.c.ply` 的 `readColor()` 只解 DC。高清档虽含 `element sh`（24×uchar/点）但**量化布局契约未逆向**——`verify/4dv-wgsl-extract.txt` 无 `f_rest`/sh_rest 说明。
- **下一步**：逆向 `element sh` 的 24 字节布局，填入 `color_sh[3:27]`。**不可瞎解**（会出假颜色）。任务 #84 已登记。

### P0-B · 从未做过桌面 WebGPU 真机视觉终验

- 所有 22+ 验收探针跑在无头 Chromium，`No WebGPU adapter found`。
- 截图里"当前浏览器不支持 WebGPU"是环境降级，不是产品缺陷。
- 因此任何"画质提升"目前只是**接线层推断**。必须桌面 Chrome 113+（shader-f16）打开 `?model=hq/cat` 人工看图。

### P1 · 已修的 4 个"看起来像坏掉"的假故障（别重复排查）

| 用户现象 | 真因 | 修复 |
|---|---|---|
| 火箭只剩一根线 | 火箭是静态场景+官方相机轨迹，靠环绕看正面；embed 下 `autoOrbitStep` 直接 return | `selforbit=1` 让作品墙自驱动视角；周期放慢 4 倍到 ~136s |
| 火箭晃 | 34s/圈太快 | `ORBIT_SECONDS = max(CYCLE_SECONDS*4, 60)` |
| 猫/婚礼/说话人是静态图片 | embed 下 `setPlaying(false)`（本为宿主驱动时间设计），作品墙无宿主 → 时间锁死 t=0 | `selfplay=1` 让作品墙自驱动时间 |
| 没声音 | 引擎零音频支持 | 作品墙用 `<audio>` 播官方原声（**非逐帧同步**），切案例/离开必停 |

**共同设计原则**：`selforbit` / `selfplay` 只在"iframe 即完整播放器"的作品墙开启；宿主 Player 默认由 postMessage 驱动视角/时间，行为不变，**绝不两边抢**。

### P1 · 火箭点数下降

高清源 694,813 点，7 段聚合后只有 425,960 点可用，比标清时代 80 万还少。诚实标注已改为 425,960，未假装提升。

### P2 · 结构性限制

- **GLB 进主画布**：`src/renderer/render-loop.ts:185-208` 把 `pointCloud` 强转 `PointCloud` 喂高斯 pass，Three Object3D 进去必崩。需分层渲染改造，属核心路径独立大 PR。
- **2D 视频矩阵的"双影"**：光流 warp 补视角实验产生菱形网格伪影，已否决并撤销判据（`docs/功能与操控性能审计-v1.0.md §7.3.1`）。别重走。
- **静态 3DGS 无真实采集案例**：需找 CC 授权真实 splat 导出。

### 明确不做（红线）

- ❌ 抢 web3D 端口（3001/5173/8000 属 web3D，永不改/不杀）
- ❌ 抓 Fab.com（ToS §1.8 明禁自动化，与频率无关）
- ❌ 抓 Gracia store（401 Missing API key，登录/付费制）
- ❌ 把 `mint v6` 标成"逐点真 4DGS"
- ❌ 拷贝 AGPL/CC-BY-NC 代码实现进 src
- ❌ 改 web3D 仓库代码（用户冻结融合）

---

## 5. 运行与接线（上手必读）

**唯一真源**：`docs/单入口端口治理-v1.0.md` + `frontend/src/lib/endpoints.ts`

| 端口 | 角色 | 状态 |
|---|---|---|
| **:5180** | 唯一对外：React 控制台 + `/engine` + `/dv` + `/gracia` + `/services`，127.0.0.1 | LISTENING |
| **:8001** | FastAPI 内部 API，仅经 5180 的 `/api` `/outputs` 代理 | LISTENING |

- 一键启动：`start-4dgs.bat`（= `node tools/dev-server.mjs --no-open`）。**只起 2 个服务**。
- web3D 段（**不动**）：3001/5173/8000。
- `single-entry.ts` 在 5180 进程内用子 Vite（`middlewareMode`, base `/engine/`）托管 viewer；`/dv` `/gracia` 静态目录 + 响应层改写；磁盘镜像零改动。
- **前端代理必须指 :8001**，绝不 :8000（曾致所有 /api 500）。
- **宿主零外链**：断网部署，`frontend/index.html` 禁引 Google Fonts 等任何 CDN，字体一律系统栈。
- **public/ 新增文件需重启栈**才可达（子 Vite sirv 启动时快照）——除非走 `/dv` 挂载（自写静态服务实时读磁盘）。
- **慢链路下载铁律**：一次性 `urlopen().read()` 超时会丢全部已收字节；必须 Range 分片 + `.part` 续传 + 长度校验。Windows 写下载列表显式 `newline='\n'`。

**左侧菜单**：新增「4DGS 研究」→「4DGS 作品墙」，外链 `/engine/assets-lab.html#wall`（hash 直达页签④）。

---

## 6. 验收体系（改代码前后都要跑）

37 个 verify/probe 脚本。常用组合（**分开跑，合并会超时 SIGTERM**）：

```bash
.venv/Scripts/python.exe verify/check_assets_lab.py                    # 18/18 静态
NODE_PATH=/d/HBuilderProjects/web3D/node_modules node verify/probe_assets_lab.cjs  # 24/24 运行时
node verify/check_embed_protocol.mjs                                   # 56/56 协议
.venv/Scripts/python.exe verify/check_orbit_stability.py               # 19/19 镜头
.venv/Scripts/python.exe verify/check_single_entry.py                  # 单入口
bash 4dgs-viewer/scripts/diff-upstream.sh                              # 上游护栏（未录 0 条）
cd 4dgs-viewer && npx tsc --noEmit -p tsconfig.json
cd frontend && npx tsc --noEmit -p tsconfig.json
```

**写新判据必查两条假绿**（v0.9.21 实证）：
1. CSS `display:flex` 盖掉 UA `[hidden]{display:none}` → 必须查 `getComputedStyle(el).display === 'none'`。
2. 只有 `max-height` 无固定 `height` 时 `scrollHeight > clientHeight` 恒 false → 比 `getBoundingClientRect().height` vs max-height。

**每条修复必须带阴性对照**：改回旧写法必须变红，否则测试锁不住问题。注入式对照要覆盖"人可能怎么写"的全部变体。

**静态审计必须配运行时取证**：看截图、采 console/network/DOM，再裁决静态结论。耗时类结论标注软件渲染环境局限。

---

## 7. 下一步建议（给接手 agent）

1. **先让用户在桌面 Chrome 看图**（零成本，最高优先级）。不确认真机画质，后面所有"画质优化"都是盲改。
2. **逆向高清档 `element sh`**（任务 #84，P0）。这是真实感的最大杠杆。先确认 24 字节布局，别猜。
3. **补下 3 个高价值 4DV 案例**：new_jazz / dance / dance_color（现成命令见 §3.2）。
4. **修 rocket 点数下降**：调整聚合采样，目标恢复到 ≥80 万。
5. **wedding4d / c4d 补进 Player 下拉**（当前只在作品墙）。
6. **P2 独立 PR**：静态真实 3DGS 资产；GLB 进主画布的分层渲染。
7. **融入 web3D 保持冻结**，除非用户明确解冻。形态 B（静态托管进 web3D FastAPI `/app`）已部署产物 `web3D/backend/static/web4d/`，待用户重启 web3D 后端验证。

---

## 8. 文档索引（按主题查）

| 主题 | 文件 |
|---|---|
| 项目规范 / 总纲 | `CODEBUDDY.md`、`.workbuddy/memory/MEMORY.md` |
| 交接与本阻碍全景 | **本文** `docs/项目交接与4DGS渲染阻碍全景-v1.0.md` |
| 体验提升清单 | `docs/体验提升清单-v1.0.md` |
| 开源库台账 | `vendors/SOURCES.md` |
| 引擎上游改动台账 | `4dgs-viewer/src/UPSTREAM.md` |
| 4DV 高清转码 | `docs/4DV高清档升级记录-v1.0.md` |
| Gracia 边界 | `docs/Gracia技术演进澄清-v1.0.md`、`docs/Gracia商店资产取证-v1.0.md` |
| 渲染器技术路线 | `docs/4DGS渲染器技术路线与标准方案-v1.0.md`、`docs/4DGS渲染源接线与宿主桥接-v2.1.md` |
| 能力审计 | `docs/真实4DGS能力审计与镜头稳定性-v1.0.md`、`docs/功能与操控性能审计-v1.0.md` |
| 端口治理 | `docs/单入口端口治理-v1.0.md` |
| 插件化 / 融入 web3D | `docs/web4D插件化引擎规范-v1.0.md`、`docs/web4D融入web3D部署指南-v1.0.md` |
| 每日工作痕迹 | `.workbuddy/memory/2026-11-15.md` ~ `2026-11-18.md` |

---

## 9. 时间戳与诚实边界

- 端口占用是瞬时状态，每次下结论前重新 `netstat -ano -p tcp | grep LISTENING`。
- 本文"能渲染"指**接线与数据链路已通**；真实 splat 画质**尚未经桌面 WebGPU 人工终验**。
- Gracia 5 个老流只验证"容器完整、非裸视频"，**不能声称逐点真 4DGS**。
- 4DV / Gracia 资产版权归原厂，**仅本机技术研究，不商用不再分发**。

---

## 10. v1.1 增量（2026-11-18 晚，本轮实测）

### 10.1 P0-A 已破解：高阶球谐不再是全 0

- **布局**（`element sh`，24×uchar/点，channel-major）：R 占 byte 0..7（SH1..SH8）、G 8..15、B 16..23；
  量化式 **`coeff = byte × 8/255 − 4`**。
- **校准方式**：用原厂 WASM oracle（hook `G0.parseSHData`，`verify/probe-sh-truth-3002.cjs`）抓
  高清档 400 点原始 24B + u32 打包真值，逐点对账：**21/24 通道 corr=1.000000、残差 ~1e-4**
  （`verify/verify_sh_layout.py`、`verify/check_sh_rest_truth.py`，阴性对照：偏移 +1 → 0/400）。
  第 8 系数（byte 7/15/23）的 vendor 单字槽未对上，按同一量化式处理并在界面标注。
- **落地**：`decode_4dv_ply.py` 输出 `sh_rest[N,24]`；`make_real4dgs_onnx.py` 写 `color_sh[:,3:27]`。
  wedding/cat/timetalk HQ 已重建（SH 非零率 100%），报告见 `verify/real4dgs-*-hq-report.json` 的 `sh` 段。
- **rocket 不是 sh3**：7 段 PLY 均无 `element sh`，字节数精确吻合无 SH 布局，配置名 `rocket_18_nosh_settings.json`。
  源数据只有 DC，引擎侧无解，已在 Player 标注「源无 SH」。

### 10.2 界面自证（HUD）

- 顶栏新增 `SH: degN（Xch）`，由 `DynamicPointCloud` 按**实际张量通道数**实时推导（48→deg3），不是写死标签。
- 资产面板新增「球谐」行：deg2 · 8 系数 · 非零率 · 校准出处（构建校验，标注清楚）。
- 修正 hq 点数虚报（400,000 → 800,000）；新增 `?model=hqfull` 全量档 1,690,832 点（对齐官方高清密度）。

### 10.3 /dv 内嵌路径：根因与修复

- **根因**：原厂 viewer 用 `location.pathname` 首段推导场景名（`/viewer/<case>`）。挂在 `/dv/viewer/<case>`
  下会解析成 `"dv"`，页面永远停在 "Drag & drop…"（用户截图现象）。
- **修复**：`single-entry.ts` 增加根级别名 `/viewer/*`、`/4dgs/*` → 4DV 镜像；`endpoints.ts` 的
  `dvEmbedUrl` 改为 `/viewer/<scene>`。**已验证**：页面源解析成功并拉起预览/设置/音视频。
- **第二个根因（已修）**：原厂在 worker 里对 ply 路径做 `new URL(path)`，而响应层把
  `http://127.0.0.1:3002` 改写成了**相对**前缀 `/dv` → `new URL` 抛 "Invalid URL" 被静默吞掉，
  进度永远 0%。修复：JS 改写改为**同源绝对地址**（`http://<host>/dv`）。
- **闭环证据**：`verify/final-dv-autoplay.png` —— 5180 内嵌路径成功拉取两段 PLY 并出图。

### 10.4 画质对比结论

- 自研引擎已真渲染 4DGS（WebGPU 实测，hqfull 169 万点 FPS≈11；hq 80 万点 FPS≈6–25 视采样窗口）。
- 与官方 :3002 画面的观感差已基本消除，三处修正：
  1) **取景**：ASSETS 新增 `cam`，按各案例 settings.json 的 camera.position/target
     经归一化 center/scale 映射（并对 Y 做与 FIX=auto 同向翻转）：wedding `[0.021,-0.145,2.155]`、
     cat `[-0.205,-1.606,5.253]`、timetalk `[0.495,0.175,2.165]`、rocket `[0,0,2.143]`。
  2) **密度补偿**：80 万降采样丢失约 55% 点，官方是全量渲染；hq/cat/timetalk 统一
     `--opacity-gain 1.35`，t≈0.40 时主体不再"幽灵化"（对比 `verify/cam-hq.png` 与 `verify/t040-hq.png`）。
  3) **时间相位**：截图/验收必须固定 t 再比（t<0.1 时人物高斯尚未被 σT 激活，看起来像残影）。
- 验收图：`verify/t040-hq.png`（80 万点 + OG）与 `verify/t040-hqfull.png`（169 万点）对官方
  `4DV.ai` 截图：构图、色相、密度已基本一致；引擎 FPS 约 6–16（80 万）/ 4–11（169 万）。
- 仍待办：FOV 引擎写死 45°、原厂 50°（在 vendor `camera-manager.ts`，属上游改动，需登台账）；
  以及 8 个未下载案例（其中 new_jazz 已开始补下）。

### 10.5 新案例全链路验证（2026-11-18 晚）

- `new_jazz`（爵士乐队，30s）已补下高清 `200w+sh2_v2`（7 段 + settings/webm/wav），
  解码 849,414 点 → 转码 800,000 点（deg2 SH 非零 100%、opacity_gain 1.35）。
- 注册 `?model=newjazz`（含原厂机位 `cam=[-0.149,-0.132,1.907]`），Player 下拉同步。
- 验收：`verify/final-newjazz-t040.png`（t=0.396，FPS≈5，SH deg3 48ch）。
- 结论：**「下载→解码→SH 转码→取景→引擎真渲染」五段链路对新案例一次打通**，
  剩余 7 个未下案例可按同一命令补齐。
- 运维注意：`public/models/` 新增文件必须重启栈才可达（子 Vite sirv 启动时快照）；
  本轮已重启，当前 :5180 / :8001 为新进程。

### 10.6 真实 4DGS 资产库（可运营闭环，2026-11-18 晚）

**页面**：侧栏「4DGS 研究 → 真实 4DGS 资产库」(`/real4dgs`)。
**API**：`backend/app/api/v1/real4dgs.py`
- `GET /api/v1/real4dgs/cases`：官方 12 案例 × 本地状态（源 PLY / ONNX / 时长 / SH sidecar / 高清源形态）。
- `POST /api/v1/real4dgs/fetch {case}`：白名单校验后调 `fetch_demo_cases.py --quality hq`，Range 续传。
- `POST /api/v1/real4dgs/build {case}`：`decode_4dv_ply.py` → `make_real4dgs_onnx.py`（80 万点 + deg2 SH + opacity 1.35），
  自动写 `<onnx>.meta.json` sidecar。
- `GET /api/v1/real4dgs/jobs/{id}`：实时日志（内存任务）。

**关键工程点**：
- `single-entry.ts` 对 `/engine/models/*` 直读磁盘（绕过子 Vite sirv 启动快照），
  资产库新转码的 ONNX **无需重启**即可被 `?asset=` 播放。
- 播放走引擎既有宿主注入：`/engine/?asset=/engine/models/x.onnx&duration=N&orbit=0&count=…`，
  资产库不新增硬编码。
- 官方高清形态分两类：`ply`（可转码）/ `container`（`.4dv`，现有链不支持，界面标注「4DV 容器·待解包」）。
  实测：`dance_color`、`shiku_dtwd` 属容器；其余可走 PLY 链。
- 既有 4 个资产的 sidecar 由 `verify/*-hq-report.json` 回填（`built_at=backfilled-from-report`）。

**验证**：`verify/assets-page.png`（5/12 可渲，状态与球谐可见）；API build `new_jazz` 24s 完成，
sidecar 落盘并可立即播放（`verify/playurl-newjazz.png`，80 万点 / SH deg3）。

### 10.7 容器案例新结论（2026-11-18 晚）

- 官方高清路径里的 `.4dv` **不是 zip**：Range 取前 16 字节 = `ply\nformat binar...`，
  即「单个压缩 PLY 改扩展名」。`dance_color` 40.3MB / `shiku_dtwd` 80.6MB。
- 因此转码链已扩展为 `_source_ply()`：清单高清路径 → 本地镜像路径（覆盖 `4dgs/long/…` 与
  `tim_talking` 异名目录），并校验 magic=`ply`；下载完成后可直接走既有解码器，无需额外解包步骤。
- 更新 `n` 个案例的下载/转码状态入口（资产库页）：
  - `ply` 类：corgi / dance / jazz / ysjf-sjg / timtalk_t1 / 已有 5 个；
  - `container` 类：dance_color / shiku_dtwd（数据到位即可转码）。
- 网络侧：4DV 公开 CDN 对连续大文件有节流（corgi 在 ~24MB/段处停顿），
  下载工具本身支持 Range 续传，重跑 `fetch` 或页面按钮会从 `.part` 继续。
  这不是引擎/格式问题。

### 10.8 4DV CDN 限流实测与下载器加固

- 现象：单连接在 ~24–40MB 处停住（socket 不关但不再出字节），`urllib` 的 45s 超时对
  "滴流/静默"不可靠；总大小实测 corgi 99MB+64.5MB、dance_color 4×40–66MB。
- 加固：`fetch_demo_cases.py` 增加**停滞看门狗**（无新增字节 25s 即抛错重连）+
  按 256KB 分片读取 + 6 次重试（`retry` 日志）+ 连接超时降到 15s；`.part` 断点续传保持不变。
- 用法：资产库「下载」按钮可反复点，任务失败后重跑从 `.part` 续传，不丢已下载字节。
- 判定：这是**数据获取带宽问题**，不是引擎/格式问题；已下载 5 个案例全部可转码可播放。

### 10.9 真渲染复核与新案例（2026-11-18 晚）

**已下载资产逐一出图（固定 t≈0.40）**：wedding 800k/22FPS、hqfull 1.69M/14FPS、cat 800k/26–30FPS、
timetalk 800k/8–29FPS、rocket 426k/40FPS；HUD 全部 `SH: deg3（48ch）`、构建校验 deg2 非零 100%。
证据：`verify/real5-*.png`、`verify/FINAL-hq-t040.png`、`verify/t040-hqfull.png`。

**发现并修复一个静默回退 bug**：
- 引擎注册表键是 `timtalk`（无 e），Player 下拉写的是 `timetalk` → `ASSETS[key]` 查不到、静默回退 `proc`
  （画面变成 24,000 点合成资产，用户会以为"真模型渲染不出来"）。
- 修复：Player 键改正 + `resolveAsset` 增加拼写别名（`timetalk→timtalk`）与**未知 model 显式 warn**。
- 另：Vite 子服务对「内容改了但 mtime 未变」的模块会下发旧 transform；改动后用 `touch` 强刷（已在流程中执行）。

**新案例 corgi 全链路**：官方 HQ 160.7MB 下载完成 → API 转码 39s（N=800,000、deg2 SH 100%）→
`?asset=` 播放 800k/27FPS。证据：`verify/real-corgi.png`。
- 注入模式新增 URL 参数：`cam=x,y,z`（机位覆盖）、`sh=…`（球谐构建校验展示）、`count=…`。
- 机位策略：只对「原厂 target≈包围盒中心」的资产搬 settings 机位（wedding/rocket/cat）；
  timtalk 原厂 target 偏离很远，回落 DEFAULT_CAMERA（`verify/real-timetalk-default.png` 可看全场景）。

**下载器并行化（解决 CDN 单连接限流）**：
- 实测单连接 ~2MB/min，16 连接 ~25MB/min 近线性；
- `fetch_demo_cases.py` 改为「32MB 窗口 × 2MB 分片 × 12 连接」+ 每片 15s 停滞看门狗 + 5 次重连 + 紧凑前缀续传；
- corgi 2 段共 160.7MB 在 ~14 分钟内下完（此前单连接会卡在 40MB）；dance_color 9+ 段已落盘、仍在续传。

### 10.10 清单闭环（2026-11-18 晚，v0.9.37）

- **Player 入口整合完成**：`/player` 的「自研 4DGS 引擎」下拉新增 `optgroup 本地资产库（下载并转码）`，
  自动从 `/api/v1/real4dgs/cases` 拉取已转码资产；选中即以 `?asset=/engine/models/…&duration=…&orbit=0` 内嵌，
  时长走 sidecar，不再依赖静态 GS_MODELS。验证：选 `lib:corgi` → iframe src 正确、画面 800k/deg2 SH。
- **FOV 台账化**：`camera-manager.ts useFov 45→50`（对齐原厂 settings.fov=50），UPSTREAM.md 记 #18；
  `dynamic_point_cloud.ts` 暴露实际 shDegree 供 HUD 自证，记 #19；`package.json` → **v0.9.37**。
- **sh3 支持**：`.4dv` long 案例的 `element sh` 是 **45×uchar（15 系数）**，解码器/转码器已按 24/45 双布局自适应；
  `dance_color` 首段转码成功：549,063 点 · **deg3 SH 15 系数非零 100%** · span 由 μT 区间自动取 6.65s。
  证据：`verify/final-dance.png`。
- **可渲资产 7/12**：new_jazz / rocket / wedding / cat / timtalk / corgi / dance_color；
  `dance`、`jazz` 已启动并行下载。
- 单段长案例的时间轴：后端 build 现在优先用解码报告的 `muT_range` 计算 span/start，
  避免把 6.6s 的一段按 settings 的 73s 拉慢 11 倍。

### 10.11 静态 3DGS 真机验收（原始数据导出，2026-11-18）

- 用真实解码数据导出标准 3DGS PLY（Inria 布局）：`verify/export_static_ply.py`
  → `public/models/compliant/gaussian/wedding-static-100k.ply`（100,000 点 / 41 属性 / 15.6MB）。
  映射：opacity 存 logit、scale 存 log；rot=(w,x,y,z)；f_dc=(sh0-0.5)/SH_C0；f_rest channel-major。
- 主画布 file-input 上传实测：解析成功、点数 24,000 → **124,000**（新增 10 万），WebGPU 渲染可见。
- **结论**：静态 `.ply` 加载/上传/渲染路径是真的通的；但主画布对非 ONNX 模型缺少独立取景/变换层
  （与 handover §4 P2 一致），观感需专门通道才能达到 4DGS 同等构图，不属"格式不支持"。

### 10.12 清单收口（2026-11-18，9/12）

- **可渲资产 9/12**：new_jazz / rocket / wedding / cat / timtalk / corgi / dance_color / dance / jazz。
  dance（986.6MiB/10段）与 jazz（590.9MiB/7段）本轮并行下载完成并转码，各 800,000 点 · deg2 SH · 29–30FPS。
  证据：`verify/final-dance.png`、`verify/final-jazz.png`。
- 资产库每条如实标注 **「首段 1/N」**（长案例仅转首段）与 sidecar 点数/球谐/时长；时长四舍五入到 0.1s。
- 剩余 3 个案例已启动并行下载：`ysjf-sjg`（1 段 PLY）、`shiku_dtwd`（1 段容器=PLY）、`timtalk_t1`（10 段 PLY）。
- Gracia 5 个 demo 仍为私有流（iframe 展示），不属本清单；静态 3DGS 见 §10.11（加载通、取景需专层）。

### 10.13 收口：官方 12 案例全部可渲（2026-11-18）

- 本轮补齐 7 个案例：corgi / dance_color / dance / jazz / ysjf-sjg / shiku_dtwd / timtalk_t1。
  **12/12 全部有 ONNX 并可播放**（资产库页与 Player「本地资产库」分组均可见）。
- 修复：timtalk_t1 高清清单是**裸文件名**（`00.c.ply…`），fetch/构建两端都按 std 清单目录补全；
  否则会拼出 `https://a1/00.c.ply` 这类无效 URL（fetch 端 10 个资源全失败的真因）。
- 事实标注：长案例（dance/cat/timtalk/…）只转**首段**，界面显示「首段 1/N」；timtalk_t1 源高清 PLY 无 `element sh`，
  诚实显示 DC。ysjf-sjg/dance_color 为 deg3（15 系数）；其余 PLY 案例 deg2（8 系数）。
- 证据：`verify/final-{dance,jazz,dancecolor,corgi,ysjf,shiku,timtalk_t1}.png`、
  `verify/player-lib-group.png`、`verify/final-hq-fov50.png`、`verify/static-ply.png`。
- 仍不可入引擎：Gracia 5 个 demo（mint v6/rigel v4 私有流，只读 iframe）；静态 3DGS 主画布取景需专层（§10.11）。

### 10.14 作品墙接入真实资产库（2026-11-18）

- 作品墙（`/engine/assets-lab.html#wall`）原为手写 4 条真实案例 + 7 条无海报占位。
  现改为**从 `/api/v1/real4dgs/cases` 动态生成 12 条真 4DGS 卡片**：
  - 海报 = 官方清单 `posterPath`（经 `/dv` 同源前缀）；播放 = `index.html?asset=/engine/models/…&duration=…&orbit=…&embed=1&selfplay=1`；
  - 保留 3 条内部技术验证（wedding4d / .4dgs / proc，无实拍海报，如实标「内部验证」）；
  - GLB 网格仍排最后，三类类型标识不混。
- 验收：墙共 30 卡片（12 真 4DGS + 3 内部 + 15 GLB），海报加载 27/27；
  点开第一张（new_jazz）iframe 进入引擎，800,000 点 / SH deg3。证据：`verify/wall-12.png`、`verify/wall-open.png`。
- 结论：图一「真实 4DGS 资产库」与作品墙**播放时走同一个自研 WebGPU 引擎**；
  前者是管理/下载/转码入口，后者是展示墙。

### 10.15 原声同步 + 统一播放规范 + 网格标识（2026-11-18）

**原声（7 个案例有官方 wav：wedding/rocket/timtalk/new_jazz/dance_color/jazz/timtalk_t1）**
- 引擎内置 `<audio>`，与时间轴同一时钟：`audio.currentTime = t × audio.duration`；
  播放/暂停/拖时间轴/倍速（`playbackRate`）/循环全部联动。自动播放被拦截时右下角出现
  「🔊 开启原声」按钮（embed 下也可见）；`?mute=1` 可静音。
- 实测（`verify/probe-audio2.cjs`）：播放中 2.57s（t≈0.234×10.99）；暂停+seek 0.5 → 5.49s；
  恢复后 t=0.635 → 6.95s。作品墙 new_jazz 卡片 iframe 内原声也在播（paused=false）。
- 资产库 API `play_url` 自动带 `&audio=…`；作品墙 12 张卡把官方 wav 透传给 iframe；
  iframe 增加 `allow="autoplay"`。

**统一播放规范**
- `Player` 默认渲染源改为**自研 WebGPU 引擎**（12 个真 4DGS 全覆盖），其余源仍可手动切换。
- 作品墙：12 个真 4DGS 全部走引擎 `?asset=`；GLB 网格走 Three.js，**不混用**。

**标识与卡片修复**
- 每张卡固定两枚 chip：类型（`4DGS · 真高斯` / `4DGS · 内部验证` / `静态网格 · 非高斯` / `网格动画 · 非高斯`）
  + 渲染器（`WebGPU 引擎` / `Three.js`）。
- 修复作品墙卡片被裁切：网格行高被容器等分（每行 142px，内容 214px），
  名称/标识被 `overflow:hidden` 吃掉；改为 `grid-auto-rows: max-content` + 卡片 flex 纵向。
- 证据：`verify/wall-chips-grid.png`（12 真 4DGS + 内部 + GLB 全部带标识）、
  `verify/player-default-gs.png`、`verify/audio-unlock.png`。

### 10.16 作品墙清理 / 原声统一 / 分段合并负结论（2026-11-18）

**已修**
- 作品墙滚动条：`.wall-grid` 与 `.wall-rail-list` 隐藏原生滚动条（保留滚轮/触控），不再有粗白条。
- 去掉 3 张无海报的内部验证卡（wedding4d/.4dgs/proc）；墙上剩 **27 张**（12 真 4DGS + 15 GLB），
  每张两枚 chip：类型 + 渲染器（WebGPU 引擎 / Three.js）。
- 原声只保留**引擎单源**：删除墙自带的独立 Audio 与“播放官方原声”按钮，避免双份/不同步；
  iframe `allow="autoplay"`。

**负结论（重要，不要重跑）**
- 多段案例（timtalk 10 段、rocket 7 段）**不能直接并集**：分段带有各自的局部坐标/相机基，
  盲目合并会得到错位大团块（实测 rocket 并集后主体错位成烟雾团）。
- 按 timeOption 给每段 μT 加偏移 + 把门控钳到 5s 窗口，可以在时间上对上，
  但仍出现条纹/漂浮（单段点密度不足 + 运动外推），明显劣于官方逐段 2.3M 流的清晰度。
  已回滚 timtalk / rocket 到合并前版本（备份在 verify/backups_onnx_hq/*.pre-merge.onnx）。
- **正确路线**：引擎实现“分段流式播放”（按 t 加载当前 5s 段的 ONNX，预取下段），
  与官方同构；单文件合并方案已被否决，不作为交付。

### 10.17 外部 4DGS 源核查与 Visionary 官方资产接入（2026-11-18）

**四处来源核查结论**
| 来源 | 真实性 | 可获性 / 限流 | 能否进自研引擎 |
|---|---|---|---|
| gracia.ai/store/projects | 付费商店（登录/API key） | **红线：不抓** | — |
| demo.gracia.ai/playcanvas.html | 5 个公开 demo（Fashion/Cycling/Doctor/Singer/Juggler），动态体积视频 `.mint`，非逐点 4DGS | 页面自带 demo token（`X-VIEW-TOKEN`，公开），走 `market.gracia.ai/api/v1/streaming` | ❌ 私有格式；已镜像的 5 个 demo 只能 iframe |
| visionary.openxlab.org.cn | 官方在线编辑器；`/models/dyn/*.onnx` 在部署站上是 SPA 伪 200，**资产不在站点** | 站点无资产 | — |
| github.com/Visionary-Laboratory/visionary | Apache-2.0，代码仓库；`models/` 仅 112B 的 onnx_dummy | 无资产 | — |

**真资产在 GitHub README 的 Google Drive 资产包**（Neural Avatar + 4DGS，22 个 ONNX）：
- 目录可列（DOM `data-id` 解析出 ID）；**单文件下载受 Drive 反滥用**：`gaussians4d.onnx` 404；
  其余 Range 可下但限速 ~130KB/s，需 `-C -` 续传。
- 已下载并接入：`mutant / hellwarrior / trex`（D-NeRF 场景）→ `4dgs-viewer/public/models/visionary/`。
  契约与自研引擎**完全一致**：`time[1] → gaussian_f16[4,000,000,10] + color_sh[4,000,000,48]`。
- 实测：WebGPU 真渲染（活跃点 3.8–6.8 万/时刻，FPS 3–9，400 万缓冲逐帧 ONNX 推理）。
  海报为本机真机截图；作品墙新增「Visionary · Mutant/Hellwarrior/T-Rex」3 卡（30 卡总数）。
- 其余 19 个 ONNX（Avatar 序列 + hook/standup/jumpingjacks/bouncingballs 等 4DGS）同包可得，
  需要时按同一 URL/续传方式加入。

### 10.18 素材库扩充：Visionary 官方 4DGS/Neural Avatar（2026-11-18 晚）

- 已接入 5 个官方 4DGS ONNX：`mutant / hellwarrior / trex / hook / standup`（D-NeRF 场景，
  `time → gaussian_f16[4M,10]+color_sh[4M,48]`），WebGPU 实测活跃点 2.6–6.8 万/时刻、FPS 7–9。
- **作品墙改为数据驱动**：`4dgs-viewer/public/models/visionary/assets.json` 登记素材；
  墙启动时 `loadVisionaryAssets()` 拉取并生成卡片（清单空时回退到 3 张内置）。
  新增素材流程：放 `<slug>.onnx` + 拍 `<slug>.png` 海报 + 在 JSON 登记（或跑 `verify/ingest_visionary.py`）。
- Neural Avatar（`0xxx_xx` 系列，3D 动态骨骼高斯）同包可下：`0007_07` 单文件 >150MB，
  Drive 限速 ~2–4MB/min，正在续传；完成后按同流程接入（kind=avatar，卡片标「3D 动态 · 骨骼高斯」）。

### 10.19 素材库再扩充：6 个官方资产 + 数据驱动接入（2026-11-18 晚）

**已接入（作品墙「Visionary 官方」组，共 6 个）**
| slug | 类型 | 契约 | 实测 |
|---|---|---|---|
| mutant / hellwarrior / trex / hook / standup | 4DGS（D-NeRF） | `time[1] → gaussian_f16[4M,10]+color_sh[4M,48]` | 活跃点 2.6–6.8 万/时刻，FPS 7–9 |
| avatar-0007_07 | **Neural Avatar（3D 动态骨骼高斯）** | 输入名 `time_emb`（引擎按"名字含 time"自动喂）；输出 17,436 点 | FPS 11 |

**接入机制（以后加素材只改数据）**
- 素材清单：`4dgs-viewer/public/models/visionary/assets.json`（slug/label/kind/duration/points/fix）；
  作品墙启动时拉取并生成卡片；`fix` 可按资产覆盖坐标校正（Avatar 实测需 `fix=none`，4DGS 默认 auto）。
- 一键接入：`python verify/ingest_visionary.py --slug … --src … --label … --kind avatar|4dgs`；
  海报：`node verify/probe-vis-poster.cjs <slug>`（本机真机截图）。
- 作品墙现有 **33 卡**：12 个 4DV + 6 个 Visionary + 15 个 GLB（类型 + 渲染器双标识）。
- 证据：`verify/wall-avatar.png`（Avatar 正立播放）、`verify/wall-clean.png`。
- 同包剩余 16 个 ONNX（13 个 Avatar 序列 + bouncingballs/jumpingjacks 等）可按同一流程接入；
  `gaussians4d.onnx` 被 Drive 限制（404）。

### 10.20 控制台 UI 规范化：作品墙内页 + 统一页头（2026-11-29）

**作品墙从外链改为控制台内页**
- 新页 `/wall`：左菜单 + 右内容网格（12 个 4DV + 5 个 Visionary 4DGS + 1 个 Neural Avatar = 18 卡），
  与「真实 4DGS 资产库」同一套页头/排版规范；支持搜索与「全部 / 4DGS / 骨骼高斯」筛选。
- 点卡片 → **全屏播放**（fixed overlay：顶部返回/新窗口/关闭 + 引擎 iframe + 右侧缩略图 rail + 左下信息卡）；
  ESC 关闭，rail 点击切换（实测 new_jazz → rocket，iframe src 同步切换）。
- 左侧菜单「4DGS 作品墙」改为内部路由 `/wall`（去掉外链图标）；「资产实验室」仍为独立外链（GLB/One-three.js 专区）。
- 网格 GLB 不混入作品墙；页面底部有「渲染支持说明」，并保留「网格资产实验室」入口。

**设计系统收敛**
- 新增共享组件：`components/PageHeader.tsx`（标题/说明/动作）与 `components/Chip.tsx`（绿/蓝/琥珀/紫/灰五种语义标签）。
- 总览 / 虚拟采集棚 / 技术台账 / 真实 4DGS 资产库 / 作品墙 统一使用 PageHeader；同一页内不再各写一套标题样式。

**渲染支持矩阵（回答「是否统一支持 4D/3DGS」）**
| 类型 | 入口 | 渲染 |
|---|---|---|
| 4DGS（4DV 采集） | 时间门控 ONNX（pos(t)+μt/σT） | 自研 WebGPU 引擎 |
| 4DGS（Visionary） | `time → gaussian/color_sh` ONNX | 自研 WebGPU 引擎 |
| Neural Avatar（3D 动态骨骼高斯） | `time_emb` ONNX | 自研 WebGPU 引擎（fix=none） |
| 静态 3DGS | PLY / SPZ / SPLAT / KSplat / SOG / compressed.ply | 同一 WebGPU 高斯管线 |
| 网格 GLB | glTF | Three.js（资产实验室，非高斯） |

证据：`verify/console-wall-grid.png`、`verify/wall-modal-rendered.png`、`verify/console-wall-open.png`。

### 10.21 资产元数据自证：点数/球谐改为从 ONNX 实测（2026-11-29）

- 发现：rocket/timtalk 在"合并实验回滚"后，sidecar 仍保留合并版的 N（1,157,167 / 2,845,230），与实际 ONNX 不符。
- 修复：直接读 ONNX 的 `COLOR` 初始化器与 `gaussian_f16` 输出维度，重写每个 `*.onnx.meta.json`：
  - `N` = ONNX 输出维度；`sh.deg/coeffs` = 按 27:45 通道是否有非零自适应判定（deg3 15 系数 / deg2 8 系数 / DC）。
  - 结果：rocket 425,960 · DC；timtalk 800,000 · deg2；dance_color 549,063 · **deg3 15 系数**；ysjf 800,000 · deg3。
  - `sh.source` 标记为 `measured-from-onnx-COLOR-initializer`，界面不再依赖可能过期的报告。
- 作品墙卡片元数据随 API 即时更新（截图 `verify/console-wall-grid.png`）。

### 10.22 播放日志消音 / 网络实测 / 插件化嵌入验证（2026-11-29）

**“一直在请求”实为每帧 console 日志**
- 来源：上游 Visionary `app/managers/animation-manager.ts`（`Set animation time to …`）与
  `utils/TimeCalculator.ts`（`[TimeCalculator] Time set to: …`），循环播放时每帧各打一条，被浏览器渲染成醒目的 error 图标。
- 处理：`web4d-boot.ts` 顶部做**定点消音**（只吞这两条前缀，其它日志保留），属附加式改动，不改上游源码。
- 实测：作品墙 iframe 播放 12s → 刷屏日志 **0 条**，画面 800,000 点正常。
- 网络实测：20s 循环播放内 `.onnx` 请求 **1 次**、引擎页 1 次；循环是时间轴归一化取模（t mod 1），不重复拉流。

**WebGPU 快照修复**
- 症状：`snapshot()` 报 `E_SNAPSHOT_BLANK`（WebGPU 交换链 present 后即清空，createImageBitmap 取到空帧）。
- 修复：`captureStream(0) + track.requestFrame()` 在合成前抓帧，失败回退 bitmap（不改上游渲染循环）。
- 实测：640×337 PNG 正常返回，宿主页缩略图显示成功。

**插件化嵌入验证（零构建）**
- SDK：`npm run build:sdk` → `dist-sdk/web4d-player.js` **37.07 kB（gzip 11.41 kB）**；
  `npm run build:sdk:embed` 复制到 `public/embed/web4d-player.js`。
- 新增零构建宿主示例 `public/embed/host.html`：`import { Web4DPlayer } from './web4d-player.js'` +
  `Web4DPlayer.create({ container, viewerUrl:'/engine/', asset:{ main, duration } })`；
  实测 `ready` → 800,000 点、`seek` 生效、`snapshot` 640px、控制台 0 错误。
- 能力表（握手返回）：`protocolVersion=1`、`webgpu=true`、`native4d=true`、`snapshot=true`、
  `formats=[4dgs, onnx, ftgs.ply, ply, spz, splat, sog]`、`originPolicy=locked`、brand 指纹。
- 证据：`verify/embed-host.png`（宿主页整页截图）。
- 迁移边界：需 WebGPU + shader-f16；ONNX 整包加载（首屏几十~几百 MB）；多段案例仍是首段；
  跨域部署需显式传 `viewerUrl` 并由 SDK 的 origin 白名单握手。

### 10.23 P0 落地：统一资产目录 + 一致性护栏（2026-11-29）

**问题**：资产元数据散落 6 处（引擎 ASSETS / Player 下拉 / 4DV 清单 / visionary assets.json /
实验室墙 / GLB MANIFEST），已出过键名漂移、回滚后 sidecar 过期等事故。

**落地**
- 新增 `GET /api/v1/asset-catalog`（`backend/app/api/v1/asset_catalog.py`）：
  聚合三类资产为统一 schema（id/group/kind/renderer/title/poster/url/duration/points/sh/segments/fix/audio/source/license/available）；
  `?renderer=engine|three` 过滤，`?all=1` 含未就绪。实测计数：**total 33 · engine 18 · three 15 · 4dgs 17 · avatar 1 · mesh 15**。
- 作品墙 `/wall` 改为**只读目录**（一个请求替代原来的两个源 + 前端拼装），UI 结构不变。
- 护栏 `verify/check_asset_catalog.py`：ONNX↔sidecar、海报/原声、Player key↔引擎注册表；
  `--api` 额外校验目录计数与可用项 url。当前 **PASS**。

**边界（P1 候选）**
- 实验室作品墙与 Player 下拉仍读各自旧清单（尚未切目录）；
- 业务页（采集棚/管线/播放器）仍保持原布局，只统一页头/组件；
- 设计护栏（禁止裸色值/自造 chip）未加。
