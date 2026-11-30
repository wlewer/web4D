# `/player` 界面职责分析与取舍 v1.0

> 分析日期：2026-11-30　｜　取证书：真实 Chromium 运行时探针 + 源码逐行回审
> **本次只做分析，不改任何产品代码。**

## 0. 结论摘要（先看这个）

| 问题 | 结论 |
|---|---|
| `/player` 播放是否调用"同样的网格播放"？ | **底层渲染器相同，调用方式完全不同**。两者都把 `/engine/` 或 `/gracia/` 的同一个 iframe 当画布，但 `/player` 是**宿主驱动**（rAF 每帧 postMessage 下发 `(view,time)`），`/wall` 是**iframe 自治**（URL 带 `embed=1&selfplay=1`，宿主零 postMessage）。不是"网格界面调用播放"的关系。 |
| 这个界面还有用吗？ | **有用，但应收缩定位**。它是自研 WebGPU 引擎**唯一的宿主协议调试台**（协议 v1，作品墙完全没有），也是程序生成 / 视频矩阵 / 生成素材三条渲染源的开发入口。但它那 3 个原厂 embed 页签（4DV 火箭 / 4DV 婚礼 / Gracia 时装）已被作品墙**完全覆盖且更全**，属于冗余。 |
| "页签很乱"属实吗？ | **属实**。侧边栏 7 项 + Player 内部 7 个渲染源页签 = 双层页签；页签内含一个 28 字长名；工具条常驻 2 个与当前播放无关的下拉；"加载生成素材"常驻 disabled 灰按钮。作品墙只有 4 个筛选 tab + 搜索框。 |

---

## 1. 横向比对（每格带证据行号）

| 维度 | `/player` → `Player.tsx`（1347 行） | `/wall` → `Wall.tsx`（309 行） |
|---|---|---|
| 路由 | `frontend/src/App.tsx:18` | `frontend/src/App.tsx:17`（`/` 也重定向到它，`:16`） |
| 资产数据源 | `/api/v1/projects` + `/api/v1/real4dgs/cases`（`:190-197`）+ 硬编码 `GS_MODELS` 9 项（`:84-94`） | `/api/v1/asset-catalog` 唯一真源（`:50`），运行时 **29 张卡** |
| 实际资产数 | 4DGS 下拉 **20 项**（9 硬编码 + 11 转码库），**不含商店 6 件 mint** | 29 张：4DGS 17 / 骨骼高斯 1 / 原厂流 11，**含商店 6 件** |
| iframe URL 生成 | `gsEmbedUrl()`（`:107-123`）→ `/engine/?model=hq&embed=1`；`dvEmbedUrl()`/`GRACIA_URL` 来自 `endpoints.ts:16-22` | catalog 的 `x.url`，engine 类追加 `embed=1&selfplay=1&count=…&sh=…`（`:60-67`）；iframe 类直接用，如 `/gracia/?mint=il-pizzaiolo` |
| 播放控制 | **宿主驱动**：rAF 每帧 `postToGs({type:'frame', t, view, playing})`（`:730-739`），另有 `resetView`（`:1202`）、`ping`（`:1271`） | **iframe 自治**：`grep postMessage` 零命中，宿主不接管时间轴/视角 |
| 时间轴/视角轴 | 宿主两条滑块（`:1294-1343`），`playing/auto` ref 驱动（`:243-251`） | iframe 内部自带（作品墙侧无滑块） |
| 协议 | v1 `__web4d:"host"` 带版本（`:207-213`），严格校验 origin + source 窗口（`:253-270`） | 无 |
| 原厂 iframe 行为 | `isVendorEmbed` 时宿主不绘制、不接管（`:218-219`、`:1275-1282`），控制条隐藏 | 点卡片直接开 iframe（`:258-261`） |
| 职责定位（源码注释） | "渲染源注册表…下方模式按钮由这张表生成"（`:13-16`） | "数据来自统一资产目录 /api/v1/asset-catalog（唯一真源）"（`:5`） |

**一句话**：`/player` 是**导演**（宿主时钟 + 协议驱动引擎）；`/wall` 是**画廊**（iframe 自己播，宿主只管选片）。两者共用同一批 iframe 渲染器，但**不是同一套播放调用**。

---

## 2. 运行时取证（真实 Chromium，2026-11-30）

| 探针动作 | 观测结果 |
|---|---|
| 打开 `/player` 默认态 | 7 个页签：程序生成 4D / 真实视频矩阵 / 加载生成素材(disabled) / 自研 4DGS 引擎 / 4DV 火箭 / 4DV 婚礼 / Gracia 时装（2024旧版·mint v6·私有编码）；3 个下拉（项目 6 项 / 生成资产 空 / 4DGS 资产 **20 项**）；iframe src=`/engine/?model=hq&embed=1`；2 条滑块；状态"连接中…" |
| 点「4DV 火箭（真实）」 | iframe src=`/viewer/rocket?nowheel&lang=en&showdemo=4dv&autostart=1`；**滑块数 0**（宿主控制条按设计隐藏）；但 7 个页签 + 2 个无关下拉仍在 |
| 点「自研 4DGS 引擎」 | iframe 同上；资产下拉 20 项；状态"连接中…"（无头 Chromium 无 WebGPU，画面显示"当前浏览器不支持 WebGPU"，属环境局限） |
| 打开 `/wall` | 29 张卡，4 个筛选 tab（全部 29 / 4DGS 17 / 骨骼高斯 1 / 原厂流 11）+ 搜索框；无 iframe |
| 点开「披萨师」 | iframe src=`/gracia/?mint=il-pizzaiolo`，能播能控（此前 headed Chrome 已终验） |
| console | 两页 `pageerror` 均为 0 |

截图留档：`verify/out/player-analysis/{player-default,player-rocket,player-gs,wall-grid,wall-open}.png`

---

## 3. "页签很乱"的根因（不是 bug，是职责堆叠）

1. **双层页签**：侧边栏 7 项（`AppLayout.tsx:21-28`：作品墙 / 播放器 / 资产库 / 实验室 / 引擎与标准 / 格式与调用 / 技术台账），Player 内部又 7 个渲染源页签（`:1093-1111`）。用户在一个页面看到 14 个"页签感"元素。
2. **名字超长**：`Gracia 时装（2024旧版·mint v6·私有编码）` 一项占去页签条约 1/4 宽度（运行时 DOM 实测）。
3. **无关控件常驻**：切到 4DV 火箭后，「项目」「生成资产」两个下拉仍显示，但只对 `manifest` 模式有意义（`:1142-1177`）；「加载生成素材」在未选资产时恒 disabled。
4. **历史堆积**：`proc/matrix/manifest` 是 v0.1–v0.4 的主线渲染源，作品墙出现后降级为调试路径，但没有从 UI 上降权。

---

## 4. 分阶段取舍方案（未执行，供决策）

### P0 · 明确职责边界（零代码改动，只改措辞/文档）
- 对外口径：作品墙 = 浏览所有真 4DGS；Player = 自研引擎与渲染源调试台。
- `endpoints.ts:36` 的 `WALL_URL` 注释仍写"资产实验室第④页签"，与现状（独立侧边栏项）不符，建议同步。

### P1 · 移除 Player 的 3 个冗余 embed 页签（独立 PR，需回归）
- 删除 `RENDER_SOURCES` 中 `dv-rocket` / `dv-wedding` / `gracia-fashion`（`:46-71`），同步 `RenderMode` 联合类型（`:17-24`）。
- `dvEmbedUrl` / `GRACIA_URL` 导入随之清理（`endpoints.ts` 中定义保留，作品墙/其他页面可能用）。
- **收益**：页签 7→4，长名消失；宿主控制条与 2 个无关下拉只在 gs/manifest 模式出现，视觉立刻清爽。
- **风险**：`dvEmbedUrl` 的 `/viewer/<case>` 原厂播放器只有 Player 这一个入口，移除后 4DV 火箭/婚礼**只能经作品墙 engine 类卡片访问**（作品墙对应 url 是 `/engine/?...`，不是原厂 `/viewer/`）——若需保留原厂视角，应先把这 2 个补进作品墙 catalog 再删页签。

### P2 · 侧边栏降噪（可选）
- 把"4D 播放器"改名为"引擎调试台"并移入资料组（与"引擎与标准""格式与调用"相邻），让主线导航只剩作品墙 + 资产库。
- 或保留现名但在 Player 顶部加一行 12px 说明："本页用于自研引擎调参与协议验证；浏览真 4DGS 请回作品墙"。

### 验收判据（每条必带阴性对照）
| 判据 | 阴性对照 |
|---|---|
| P1 后 `RENDER_SOURCES` 不含 `dv-rocket`/`gracia-fashion`，页签 DOM 数 ≤4 | 把任一 `kind:"embed"` 项加回，页签数判据必须变红 |
| P1 后 `/player` 不再出现 `/viewer/rocket` iframe | 恢复 `dvEmbedUrl("rocket")`，运行时探针必须检出该 iframe |
| 作品墙仍 29 卡且 6 件商店 mint 可点开 | 删 `mint-assets.json` 一件，卡片数判据必须变红 |
| gs 模式仍每帧下发 `frame` 协议（`/engine/?model=hq&embed=1`） | 注释掉 `:733-738` 的 `postToGs`，协议探针必须红 |
| 侧边栏"作品墙"仍是 `/` 重定向目标 | 改 `App.tsx:16` 指向 `/player`，路由探针必须红 |

---

## 5. 诚实边界

- 运行时探针用无头 Chromium，**无 WebGPU**，`/player` 默认画面显示"当前浏览器不支持 WebGPU"。这只证明 UI 结构与 iframe URL，不证明引擎画质；画质结论以此前 headed Chrome 终验为准。
- catalog 中 6 件 mint 的 url 未带 `selfplay`/`selforbit`（与 engine 类卡片不同），但 headed Chrome 实测能播能控，说明 mint 模式自带自动播放；本次未改动该链路。
- §0–§4 的**分析阶段**未修改产品代码；§6 的**布局实施**只改 `Player.tsx` 的 JSX 视觉层，见下。

---

## 6. 布局实施记录（2026-11-30 · 用户「做好设计布局不然太过于乱了」）

按 P0 职责口径 + 纯视觉降噪执行，**未删任何页签、未改 state/effect/API/协议**。

### 6.1 改动（`frontend/src/pages/Player.tsx`）
| # | 改动 | 性质 |
|---|---|---|
| 1 | `TAB_SHORT` 短名映射：`Gracia 时装（2024旧版·mint v6·私有编码）`→`Gracia 时装` 等 4 项；完整说明仍在 `title` | 显示层 |
| 2 | 页签按 `slice(0,3)` / `slice(3)` 分「内部调试源 / 真实采集源」两组，中间竖线；状态灯 `ml-auto` 右对齐 | 视觉分组 |
| 3 | 工具条抽 `groupLabel()`，拆「素材源 / 引擎 / 播放」三组，组间 `gap-2`、组内 `gap-1.5` | 视觉分组 |
| 4 | 引擎组（资产下拉/重置视角/独立窗口）只在 `activeMode === "gs"` 出现，独立窗口不再常驻 `ml-auto` | 模式降噪 |
| 5 | 播放组在 `isVendorEmbed` 时隐藏，与底部控制条显隐规则一致 | 模式降噪 |
| 6 | 素材源组**保持常驻**：「加载生成素材」页签 disabled 依赖 `selAsset`，隐藏会导致功能断链 | 防功能断链 |

**未做**：未删 3 个原厂 embed 页签（那是 P1，涉及 `/viewer/<case>` 原厂视角入口丢失风险，需先把它们补进 catalog 再单独 PR）。

### 6.2 验收
- `verify/check_player_layout.py` **18/18**：L1–L12 布局判据 + N1–N4 阴性对照（去短名/去分隔/恢复常驻播放组/去组标签必红）。
- `verify/probe_player_layout.cjs` **9/9**：逐模式截图 + 可见控件统计——gs 三组齐全；rocket 播放组与引擎组隐藏且原厂 iframe 正确；proc 播放组恢复；素材源组四模式常驻；无 JS 错误。
- 截图 `verify/out/player-layout/{default,gs,rocket,proc}.png`：页签整行宽松、三组标签清晰，4DV 火箭模式下工具条只剩素材源组，火箭画面正常。
- 全量回归全绿：pedestal 15/15、sky type 20/20、sky pixels 5/5、store integration、streamable、wall UI、筛选 11/11、tsc。
