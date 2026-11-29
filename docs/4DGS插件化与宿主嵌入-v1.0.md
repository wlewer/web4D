# 4DGS 插件化与宿主嵌入 · v1.0

> 2026-11-15 · 对应播放器 `VIEWER_BUILD 0.9.7` / 嵌入协议 **v1**
> 代码：`4dgs-viewer/src/embed/{protocol,bridge,host-sdk,web4d-element,index}.ts`
> 验收：`verify/check_embed_protocol.mjs`（48 项）、`verify/check_embed_runtime.mjs`（34 项）

---

## 0. 一句话结论

**我们的技术研究已经越过「能渲染」这条线，卡在「别人用得起来」这条线上。**
越过线的那部分（容器格式、跨平台导入、原生 4D 零推理 seek）是**资产层能力**，
别人没有；卡住的那部分只是**外壳**——所以本轮把外壳补成插件：

| 之前 | 现在 |
|---|---|
| 内嵌 = 一个写死了资产表的页面 + 3 条 postMessage | 内嵌 = **37.1 KB 零依赖 ESM**，三行接入，或一个 `<web4d-player>` 标签 |
| 宿主发命令不知道成没成 | 命令 Promise 化 + 请求 id + 超时 + **闭集错误码**（宿主能据此降级） |
| `postMessage(..., '*')` 任何父窗口都能驱动 | origin 白名单（显式 / referrer 推导 / 兜底如实上报 `originPolicy`） |
| 换资产要改我们的源码 | `?asset=&motion=&duration=` **宿主注入**，播放器不用改、资产不用搬进我们仓库 |

---

## 1. 现有研究到底达到什么效果（按「能不能给别人用」排序）

### 1.1 成熟度分级

| 能力 | 状态 | 硬证据 | 缺什么 |
|---|---|---|---|
| **`.4dgs` 容器 v0.1**（32B 头 + TOC + 64B 对齐 section） | **可用** | 双实现（Python `tools/4dgs/4dgs_ref.py` / TS `src/io/4dgs_container.ts`）逐位一致：文件 sha256、TOC 全字段、`motion.bin` sha256、`pos0/opac/sh` 字节 sha256 **全等** | shN（SH band 1–3）未实现，遇到 `SH0C>3 列` 显式拒绝 |
| **体积优势** | **可量化** | 婚礼 400k：`19.25 MB` vs ONNX `177.60 MB`（**9.2×**）；火箭 800k：`33.46 MB` vs `355.20 MB`（**10.6×**） | — |
| **跨平台导入 L0 零损失** | **可用** | `.ftgs.ply v1` 往返：真实婚礼五字段逐位相同、Σ 1.7e-7、`motion.bin` 逐字节 | 4DV `.c.ply` 只有解码脚本，没有产品级 loader |
| **跨平台导入 L1 拟合** | **可用（有边界）** | 逐帧序列 → motion 误差 0.02%、μt 0.02%、σt 1.1%；采样律 K≥12 才可辨识 σt（K=6 时 49.2%） | 拟合质量依赖帧间隔 ≲ σT，已写进 §7.4 |
| **跨平台导入 L2 拒绝** | **已明确** | Gracia `.mint` 是神经体渲染不是高斯 → 不假装支持 | — |
| **TSOG v1 分发** | **可用** | 婚礼 `19.25 → 8.11 MB`（42%），官方 `validate-tsog.mjs --require-profile` **PASS** | `shN` 同缺 |
| **原生 4D GPU 求值** | **可用** | seek = 一个 16B uniform（ONNX 逐帧推理是 46.4 MB/帧）；`?model=wedding4d` 真机出画 | 只在 4DV 资产上验过；其它来源的运动学还没跑过 native 路径 |
| **跨引擎读通** | **可用** | `verify/check_ftgs_official_player.mjs` 直接 import FreeTimeGS 官方解析器读我们的产物 | — |
| **插件嵌入** | **本轮补齐** | 协议 54 项 + 运行时 37 项全绿；真播放器 `?asset=` 注入在真机 GPU 上 ready（24000 点） | 多实例同页并发未压测；`snapshot` 真机未验 |
| **品牌水印 / 来源溯源** | **可用（v0.9.10）** | `BRND` section + `bind` 内容绑定；四处指纹逐字一致（容器×2 / 协议 / SDK）；Python 与 TS 独立算出同一个 `bind`；8 项阴性对照含「水印移植」「内容重组」 | 非对称签名（`sig` 键预留，P2）；防止剥离未做（剥离后文件仍合法，这是刻意取舍） |

### 1.2 一句话读法

- **资产层**（容器 / 导入 / 分发 / 体积）：这是**别人没有的**。目前 4DGS 生态里没人做「各平台产物 → 一个共同母版 → 再分发成有生态的格式」这件事，我们做了并且用第三方代码验证过。
- **渲染层**（原生 4D 求值）：这是**我们知道怎么做得比别人省**的（seek 零重算）。但它依赖 Visionary 内核，护城河不如资产层深。
- **接入层**（插件）：本轮从 0 补到可用。

---

## 2. 改造前的内嵌是什么样（5 个硬伤，都带证据）

| # | 硬伤 | 证据（改造前） | 后果 |
|---|---|---|---|
| H1 | 资产表硬编码在源码里 | `web4d-boot.ts:14-64` 的 `ASSETS` 常量，只能 `?model=key` | 第三方无法用自己的资产，除非改我们源码 |
| H2 | 协议只有 3 条消息、无请求 id、无回执、无超时 | 旧 `web4d-boot.ts:504-532` 只认 `frame / resetView / ping` | 宿主发命令只能「发完猜」，不知道成败 |
| H3 | `postMessage(..., '*')` 且只校验 `e.source === window.parent` | 旧 `web4d-boot.ts:471-474` | 任何把播放器 iframe 进去的站点都能驱动它，且不校验 origin |
| H4 | 无能力协商 | 无 `capabilities` 概念 | 宿主不知道有没有 WebGPU、支不支持原生 4D，只能写死 UI |
| H5 | 无 dispose / 进度 / 降级契约 | 只有 `ready` / `error` 两条字符串 | 集成方只能自己写轮询；关页面时 GPU 资源不释放 |

> 这 5 条都是「demo 能跑、产品不能用」的典型。它们不影响我们自己演示，只影响别人接入。

---

## 3. 插件形态选型（四档，结论：全都要，但边界要清楚）

| 档位 | 形态 | 接入成本 | 能力上限 | 适合谁 | 本仓库状态 |
|---|---|---|---|---|---|
| **S0** | `<iframe src="…?embed=1&asset=…">` 裸嵌 | 一行 HTML | 受限于协议 | 任何后台系统、CMS、邮件里的富媒体 | ✅ 支持（`?embed=1`） |
| **S1** | **`<web4d-player>` 自定义元素** | 一行标签 + 一个 module script | 内置控件 + 事件 | 非前端团队、低代码平台、官网 | ✅ 本轮新增 |
| **S2** | **`Web4DPlayer` SDK（ESM 37.1 KB，零依赖）** | `create()` 一行 | 全部命令 + 事件 + 宿主时钟 | Vue/React/Next/uni-app 前端团队 | ✅ 本轮新增 |
| **S3** | 直接说协议（自己 postMessage） | 中等 | 同上，但要自己实现状态机 | 微前端基座、不能引第三方 JS 的政企环境 | ✅ 协议层导出（`./protocol`） |

**为什么不做「同页直接挂载引擎」**：引擎吃 WebGPU + 全局单例 device shim（`index.html` 里的 `GPUAdapter.prototype.requestDevice` 缓存），第二个实例会和第一个抢 device；且 `onnxruntime-web` 的 WebGPU EP 与渲染器必须共享同一个 device。iframe 是唯一能做到「同页放 N 个播放器还不互相污染」的隔离边界。**这是刻意选择，不是偷懒。**

**为什么 S2 的产物必须是零依赖单文件**：嵌一个播放器却要求宿主接受 three.js + gl-matrix + onnxruntime 的依赖树，等于让宿主为一个功能付出整个包体积。SDK 只用 DOM + postMessage。

---

## 4. 协议契约 v1

### 4.1 设计决策（每条都对应一个踩过的坑）

| # | 决策 | 为什么 |
|---|---|---|
| D1 | **资产是构造参数，不是运行时命令** | 引擎的 ONNX 模型注册 / `pointCloud` 生命周期不能安全热替换（现有 UI 切资产也是整页重载）。协议里没有 `load`，`ready` 事件携带当前资产 |
| D2 | **`frame` 是状态覆盖，不是事件** | `{t, view, playing}` 幂等、可丢、不需要保序；丢了下一帧补上。**不加 requestId、不要 ack**，否则 60fps = 60 次 ack 风暴 |
| D3 | **`hello` 是唯一必须的第一步** | 宿主先拿 `capabilities` 才能决定 UI；先发命令再协商就是猜 |
| D4 | **版本精确相等，不做宽容解析** | 宽容会让不兼容静默变成性能异常（"能跑但卡"），比报错难查十倍 |
| D5 | **错误码是闭集** | 宿主据此做降级（`E_NO_WEBGPU` → 换海报；`E_ASSET_FETCH` → 重试/换签名；`E_VERSION` → 提示升级）。码不闭集 = 宿主没法决策 |
| D6 | **被拒绝的消息不回执** | 给未授权方回错误等于确认"这里有播放器且我会回话"。宿主侧看到的是超时，排查入口是播放器 console 的 warn |

### 4.2 消息表

**宿主 → 播放器**（`{__web4d:'host', v:1, type, …}`）

| type | 必带 | 回执 | 语义 |
|---|---|---|---|
| `hello` | `requestId` | ✅ `capabilities` | 握手 + 能力协商 |
| `frame` | `t` | ❌ | 时间/视角状态覆盖（宿主时间权威） |
| `seek` | `t`,`requestId` | ✅ | 精确定格，返回实际生效 t |
| `play` / `pause` | `requestId` | ✅ | 播放器自驱时钟开关（宿主发帧时它会让位） |
| `setView` | `view`,`requestId` | ✅ | 归一化视角 0..1（绕 Y 一圈） |
| `resetView` | `requestId` | ✅ | 回到默认机位 |
| `setRotation` | `preset`,`requestId` | ✅ | `base/x180/y180/z180` |
| `resize` | `width`,`height` | ❌ | 尺寸提示（画布跟随由引擎自己处理） |
| `snapshot` | `requestId` | ✅ | 截图；取不到内容抛 `E_SNAPSHOT_BLANK`，**不返回透明图** |
| `dispose` | `requestId` | ✅ | 释放循环/时钟 → 回 `disposed` |

**播放器 → 宿主**（`{__web4d:'viewer', v:1, type, …}`）：`capabilities` / `ready` / `progress` / `ack` / `error` / `time` / `stats` / `warn` / `disposed`。

`capabilities` 的字段（宿主据此决定 UI，不要靠猜）：`protocolVersion` · `viewer` · `webgpu` ·
`native4d` · `cameraControl` · `snapshot` · `formats` · `rotation` · `originPolicy` ·
**`brand`**（v0.9.10 新增，播放器品牌指纹；**缺省给空串而不是默认值**——否则「对方没说」
会被当成「对方说了同一个」，见 §7.4）。

### 4.3 时序

```
宿主                                  播放器(iframe)
 |  create({container, viewerUrl, asset, timeoutMs})
 |  ── iframe.src = /?embed=1&asset=…&duration=…&hostOrigin=… ──▶  启动 WebGPU + 载资产
 |                                        │
 |  ◀── {type:'capabilities', requestId} ─┤   (hello 回执)
 |  ◀── {type:'progress', phase, ratio} ──┤
 |  ◀── {type:'ready', asset, pointCount} ┤   ← 两件都到齐，create() 才 resolve
 |                                        │
 |  ── {type:'seek', t:0.5, requestId} ──▶│  applyTime → 写 16B uniform
 |  ◀── {type:'ack', requestId, {t:0.5}} ─┤
 |  ── {type:'frame', t, view, playing} ─▶│  每帧一条，无回执
 |  ◀── {type:'stats', fps, activePoints}─┤  1Hz
```

**关键**：`create()` 只有在 **capabilities 与 ready 两件都到齐**时才 resolve（`host-sdk.ts:625`）。
踩过的坑：早期实现一进 `resolveConnect` 就把 waiter 置空，先到的那一件不满足条件时 waiter 被永久丢弃 →
`create()` 永远挂着，宿主看到的是「一直转圈且没有任何错误」。同类坑还有第二个：握手超时曾按 `state` 判断，
而播放器会先自发 `ready` 把 state 置成 ready，于是「不回应 hello」的播放器让 `create()` 永不超时。
现在超时判据是「有没有拿到 capabilities」，与 state 无关（`host-sdk.ts:244`）。

### 4.4 状态机

```
idle ──create()──▶ connecting ──progress──▶ loading ──ready+caps──▶ ready
                        │                      │
                        └──── error(E_*) ──────┴──▶ error(code)   [不可恢复，需宿主降级]
ready ──dispose()──▶ disposed
```

`E_NO_WEBGPU` 一定进 `error`，**不会**停在 connecting——宿主不必自己写超时猜。

---

## 5. 安全

| 面 | 措施 | 位置 |
|---|---|---|
| origin | `?hostOrigin=`（显式，逗号分隔）> `document.referrer` 推导 > 兜底 `*` 并**在 capabilities 里如实上报 `originPolicy:'open'`** + console.warn 一次 | `bridge.ts:88` |
| 消息来源 | 只认 `e.source === window.parent`（兄弟 iframe / 自发自收一律丢） | `bridge.ts:253` |
| 消息结构 | 白名单拷贝（不是 `raw as Command`），未知字段丢弃，`requestId` 长度上限 128 | `protocol.ts:261` |
| 投递 | 精确 `targetOrigin`，不用 `'*'`（白名单只有 `*` 时才退回 `*`） | `bridge.ts:targetOrigin` |
| 资产 | 跨域资产需 CORS；私有资产用**签名 URL 的 query 参数**（iframe 里的 `fetch` 无法带自定义头，这是 iframe 方案的硬约束，必须在文档里说清） | 本文件 §7.3 |
| 无 eval / 无远程代码 | SDK 与播放器都不 `eval`、不动态 `import()` 远端脚本 | — |

**已知取舍**：兜底 `originPolicy:'open'` 是兼容老 iframe 的过渡态（老的 `Player.tsx` 没有 `hostOrigin`）。
生产接入应一律走 SDK —— SDK 会自动带 `hostOrigin`，白名单默认生效。收紧兜底需要改宿主页，另开 PR。

---

## 6. 性能与资源

| 指标 | 数值 | 说明 |
|---|---|---|
| SDK 体积 | **37.1 KB**（未压缩 ESM，含 sourcemap 另算） | 零运行时依赖 |
| 协议单测 | 48 项，< 1s | 不需要浏览器 |
| 运行时验收 | 34 项，约 2 min | 含真播放器加载 10.7 MB ONNX |
| seek 成本 | **16 B uniform** | 对比逐帧 ONNX 推理 46.4 MB/帧 |
| 每帧消息 | 1 条 `frame`（约 60 B） | 60fps ≈ 3.6 KB/s |
| 同页实例 | 受 iframe/GPU 上下文限制，**建议 ≤ 2** | 每实例一个 WebGPU device；多实例未压测（P2） |

**可见性暂停未做**：iframe 被 `display:none` 或滚出视口时引擎仍在渲染。宿主可以用 SDK 的 `pause()` 手动处理；
自动做需要 `IntersectionObserver` + `visibilitychange` 双判据，列入 P1。

---

## 7. 作为「项目独特性」的三层护城河

### 7.1 资产层（最深）

别人给的是「一个能播 4DGS 的播放器」；我们给的是「**各平台 4DGS 产物的共同汇点**」：

```
FreeTimeGS .ftgs.ply ─┐
4DGaussians / 4DGT   ─┼─▶  .4dgs 母版（无损 / 可逐位判据）─┬─▶ .tsog v1（有生态，42% 体积）
Instant4D 逐帧 PLY   ─┤                                   └─▶ .ftgs.ply（互通往返）
4DV .c.ply           ─┘        Gracia .mint（不是高斯）→ 明确拒绝
```

这条链的每一环都有第三方判据（FreeTimeGS 官方解析器、TSOG 官方 CLI），不是自说自话。

### 7.2 渲染层（较深）

原生 4D 求值让「拖时间轴」和「转视角」同成本。这是**体验差异**，客户能立刻感觉到；
但它建立在 Visionary 内核上，属于"我们知道怎么用得好"，不是独占资产。

### 7.3 接入层（本轮补齐，最浅但最容易被客户看见）

一个 SDK + 一个标签 + 一个 URL。**客户评估时先看到的是这一层**——所以这一层做不好，前两层再强也没人往下看。

**产品化建议**（未实现，属商业形态）：资产托管 + 签名 URL + 播放次数计量。
`backend/`（FastAPI）已有项目/任务骨架，加 `GET /api/embed/{asset_id}` 返回
`{viewerUrl, asset, motion, duration, poster, expiresAt, signature}` 即可让客户「拿一个 JSON 就嵌好」。

### 7.4 品牌层（v0.9.10 追加，横跨前三层）

前三层都在回答「我们做得更好」，但都回答不了一个很实际的问题：**东西出去了，怎么知道是谁的。**
资产被转手、被上传到别人的平台、被别人打包进自己的产品之后，文件名可以改、目录结构可以重组、
页面上的 logo 可以抠掉。所以指纹必须落在**内容本身**里。

| 落点 | 机制 | 宿主/客户能拿它做什么 |
|---|---|---|
| `.4dgs` 容器 | `BRND` section（JSON，含 `bind`） | 任何读容器的工具都能判「出自哪条管线」，且水印**不能搬到别的资产上**（`bind` 与内容绑定） |
| `.ftgs.ply` | 头注释 `web4d_brand` | 走 FreeTimeGS 生态分发时同源可查；PLY 读端一律忽略注释，零互操作代价 |
| 嵌入协议 | `capabilities.brand` | 宿主可断言「我连的是哪家的播放器」（多租户排查用） |
| SDK 产物 | banner + 导出的 `BRAND_ID` | 拿到 `web4d-player.js` 的人能知道是谁构建的 |

**边界必须说清楚，否则会被当成功效宣传**：这不是防伪签名、不是 DRM、不阻止任何人播放。
算法公开、无密钥 ⇒ 可伪造。它成立的三件事是：① 提高伪造成本；② 让水印无法直接移植；
③ 内容被重组却沿用旧水印时会被发现。真要密码学级来源认证，得走非对称签名（规范里
`sig` 键已预留，属 P2）。详见 `spec/4dgs-container-v0.1.md` §5.3.4。

> 这条为什么算护城河：它依赖的是「我们同时掌握格式 + 编码器 + 播放器 + SDK」。
> 只做播放器的人没法让指纹落进别人的资产文件里；只做格式的人没法让播放器主动上报。
> 这也是唯一一层**在客户把东西拿走之后还继续起作用**的能力。

---

## 8. 落地清单

### 已完成（本轮）

- `src/embed/protocol.ts` 协议单一真源（零依赖，Node 可测）
- `src/embed/bridge.ts` 播放器侧桥（origin / 版本 / 回执 / 事件 / stats）
- `src/embed/host-sdk.ts` `Web4DPlayer`（状态机 / Promise 化命令 / 宿主时钟 / dispose）
- `src/embed/web4d-element.ts` `<web4d-player>`（Shadow DOM + 内置控件 + 降级层 + SSR 安全）
- `src/embed/index.ts` + `vite.sdk.config.ts` + `npm run build:sdk`（37.1 KB ESM）
- `web4d-boot.ts` 接协议 + `?asset=&motion=&duration=` 宿主注入 + `captureCanvas` + `progress`
- `embed-demo.html`（宿主示例，可被脚本驱动）、`public/embed-mock.html`（假播放器，含 5 种故障模式）
- 验收：`check_embed_protocol.mjs`（48/48）、`check_embed_runtime.mjs`（34/34）

### P1（接入体验，下一步）

1. **`IntersectionObserver` 自动暂停**（不可见就停渲染，省电省风扇）
2. **`poster` 属性**（ready 前显示首帧/海报，避免黑块）
3. **多实例压测**（同页 2 个播放器 + 一个 three 场景，量 GPU 内存与 fps）
4. **`snapshot` 真机验证**（沙箱已通过"取不到就报 E_SNAPSHOT_BLANK"的路径，取到内容的正路只有真机能验）

### P2（资产层补齐）

5. **`shN`（TSOG band 1–3）**：需要 `SH0C>3 列` 的样本；当前两个资产都是 degree 0，**无样本可测**
6. **引擎直读 `.4dgs`**：`io/4dgs_container.ts` 已就绪，但需要给 `PointCloud` 加「外部属性缓冲」入口 —— **触核心渲染路径，必须独立 PR + 真机回归**
7. **LOD 分级 + `CHNK` 时间分块流式**：判据「关掉门控帧率必须掉」需要真 GPU 计时

---

## 9. 验收判据与复现

```powershell
# 协议层（不需要浏览器/GPU）
node verify\check_embed_protocol.mjs          # 54/54

# 运行时（自动拉起 vite dev；--headed 可看画面）
node verify\check_embed_runtime.mjs            # 37/37

# 品牌指纹（容器 + 跨实现 + 分发表面）
.venv\Scripts\python.exe verify\check_brand_watermark.py   # 50/50
```

| 组 | 判据 | 阴性对照（改回旧行为必须变红） |
|---|---|---|
| 协议 | 54 项：字面量夹具 / 拒绝矩阵 / 回执义务表 / 数值口径 / 事件校验 / URL 构造 | G1 改坏 type 立刻被拒；G5 键集合比对对多余字段敏感 |
| 正常链路 | `create()` 拿到 ready、点数与资产来自播放器上报 | 2.1 换另一种时序（capabilities 先到）也必须 ready |
| 命令语义 | `seek` 有回执、`setView` 穿过 iframe、`play` 后 t 前进、`pause` 后 t 不动 | 3.4 若有两个时钟在跑，t 会继续变 → 红 |
| 超时 | 不 ack → `E_TIMEOUT`，且真的等了 ≥1s | 4.3 防「瞬间失败」冒充 |
| 版本 | v2 → `E_VERSION` | 5.1 若宽容解析会连上 → 红 |
| 握手 | 不回应 hello → `E_TIMEOUT` | 6.1 若 state=ready 就放行 → 红（**这条抓出过真实 bug**） |
| 无 GPU | `E_NO_WEBGPU` 一路传到宿主 + 元素降级层可见 | 7.1 / 10.5 若退化成笼统"加载失败" → 红 |
| origin | 白名单指向别的域名 → **0 条回包**；不指定 → 有回包 | 8.1/8.2 成对，缺一则可能是"播放器坏了"而非"被拒了" |
| 真播放器 | 有 GPU：ready + 点数>0 + 资产 URL 就是注入的那个 + duration=8 | 9.3 若退回内置资产表 → 红 |
| 元素 | ready + Shadow DOM 隔离（宿主 18px / 内部 4px） | 10.5 无 GPU 时必须 fire `web4d-error` |
| 品牌 | 替身报假指纹（`…aa`）宿主也必须原样收到；真播放器报的必须 == 源码 `BRAND_ID` | 1.6 若 SDK 写死常量 → 红；9.6 若又连回替身 → 红 |

### 沙箱实测记录

- 本机有 WebGPU：`9.1-9.4` 走 ready 分支，画面见 `verify/embed-real-ready.png`（24000 点程序化资产，宿主页顶部徽章 `v1 · webgpu=true · native4d=true · origin=locked`）。
- `<web4d-player>` 截图见 `verify/embed-element.png`。

---

## 10. 风险与未验证

| 项 | 状态 | 说明 |
|---|---|---|
| `snapshot` 取到内容 | **未验证（真机）** | 沙箱只能验「取不到时抛 `E_SNAPSHOT_BLANK`」。WebGPU 交换链 present 后清空是浏览器实现细节，必须在目标机型上真跑一张 |
| 多实例并发 | 未压测 | 每实例一个 device，建议 ≤2 |
| 兜底 `originPolicy:'open'` | 过渡态 | 老的裸 iframe 没带 `hostOrigin`；生产走 SDK 即锁 |
| 签名 URL | 未实现 | iframe 内 fetch 不能带自定义头，私有资产只能靠 query 签名 |
| 品牌水印的「可伪造」 | **已知边界，不修** | 无密钥 ⇒ 任何人都能算出合法 `bind` 并写上同一指纹。它只提供溯源与防移植，**不提供真伪判定**。对外表述必须写清，否则一旦被当防伪宣传就是合规风险 |
| 品牌水印的「可剥离」 | **已知边界，刻意保留** | `BRND` 属可忽略 section，删掉文件仍合法。这是为了让水印不损害互操作；代价是剥离门槛极低（删一个 section + 清一个 flag）。要更硬的方案需签名 + 授权校验，属 P2 |
| Gitee push | 积压 | 本地已积压多个 commit，`Access token is expired`（403），需重新生成令牌并清理 Windows 凭据管理器里的 `gitee.com` 条目 |

---

## 11. 三行接入（给客户看的版本）

```html
<script type="module">
  import { defineWeb4DPlayer } from 'https://your-cdn/web4d-player.js';
  defineWeb4DPlayer();
</script>
<web4d-player src="/api/assets/wedding.4dgs" duration="11" controls autoplay
              style="height:480px"></web4d-player>
```

需要完整控制权时：

```ts
import { Web4DPlayer } from 'web4d-player';

const player = await Web4DPlayer.create({
  container: document.querySelector('#stage'),
  viewerUrl: 'https://viewer.example.com/',      // 跨域也可以，SDK 自动带 hostOrigin
  asset: { main: '/api/assets/wedding.4dgs', duration: 11 },
  timeoutMs: 20000,
});
player.on('error', ({ code }) => {
  if (code === 'E_NO_WEBGPU') showPosterFallback();
});
await player.seek(0.5);                          // 带回执
player.play();                                   // 宿主时钟驱动，可与页面其它内容对齐
```
