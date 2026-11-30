# Gracia 商店资产取证（v1.0 · 2026-11-16）

> 用户给两个链接：`store/creator/content/bad37769-874b-4f8f-80d1-a2f287496126` 与
> `store/projects?tag=sport`，要求"必须是真实 4D 高斯，避免视频以及残次品"。
>
> 结论：**这两个 store 链接的资产拿不到，也不该假装拿到**。合规替代是 5 个公开 demo
> 老格式流（已下 2 个、补 3 个中），但它们**不是我能逐点验证的真 4DGS**——真正可实证的
> 真 4DGS 是本地 4 个 4DV 高清 ONNX。

---

## 0. 直接结论

| 诉求 | 结果 | 证据 |
|---|---|---|
| 下载 `bad37769...` 这个 store 资产 | ❌ **拿不到** | `market.gracia.ai/api/v1/streaming/content/bad37769...` 无 token → **401 Missing API key**；用公开 demo 的 `X-VIEW-TOKEN` → **404 "Content part not found by streaming id"** |
| 从 `store/projects?tag=sport` 批量下载 | ❌ **拿不到** | 页面是 SPA，静态 HTML 只有 `<script src="/assets/index-e64fbea3.js">`，无项目数据；API 需登录/API key；外网浏览器直连在沙箱超时 |
| 这些 store 资产是视频还是 4DGS？ | ⚠️ **无法证明** | 拿不到数据，不能下结论；不猜 |
| 本地现有 5 个 Gracia demo 是真 4DGS 吗？ | ⚠️ **诚实说：不能逐点验证** | metadata 是 `mint v6 / rigel v4` 老格式，私有压缩容器；我只能验证它是非视频容器、chunk 完整，但**解不出 pos/motion/σT** |
| 那什么是可实证的真 4DGS？ | ✅ **4DV 高清 4 个** | `real4dgs-{wedding,rocket,cat,timtalk}-hq.onnx`，从 `.c.ply` 逐点解出 pos/motion/μt/σT，40~80 万点，见 `docs/4DV高清档升级记录-v1.0.md` |

---

## 1. 取证过程（不靠印象）

### 1.1 store 资产需要独立授权

```text
GET https://market.gracia.ai/api/v1/streaming/content/bad37769-...
→ 401 {"message":"Missing API key","errorType":"ResponseStatusException"}

带上公开 demo 的 X-VIEW-TOKEN 再请求
→ 404 {"message":"Content part not found by streaming id: bad37769-...",
       "errorType":"NoSuchElementException"}
```

说明 store 的 content id 与 demo 的 streamingId 是**两套体系**，公开 token 不覆盖 store 内容。

### 1.2 sport 页面是纯 SPA

- `curl https://gracia.ai/store/projects?tag=sport` → 200，HTML 仅 4,983 字节；
- 唯一脚本 `/assets/index-e64fbea3.js`（1.83 MB），页面数据全靠 JS 运行时 fetch；
- 静态抓取出 "Gracia" 一个词，无项目名/格式/API 端点；
- 探测 `/api/v1/projects?tag=sport` 等 4 个猜测端点 → 全部返回 SPA HTML（不是 API）；
- 浏览器真跑该页 → 外网直连超时（沙箱限制），无法抓 network。

**因此不能列出 sport 分类下的资产清单，也不能下载。**

### 1.3 合规替代：5 个公开 demo 老格式流

`runtime/gracia/demos.all.json` 的 5 个 streamingId（Singer=Amy May 音乐演出 / Juggler / Doctor / Cycling / Fashion）用公开 `X-VIEW-TOKEN` 可访问：

- metadata 200、header 200、`/chunks?indexes=N` 200；
- 分片头 `SANT\x01`，Range 206，每片 10~12 MB；
- 已下 Fashion（16 片）+ Cycling（29 片），本轮补 Singer / Juggler / Doctor。

但**这些是 2024 老 demo**（`fileType=mint v6 / renderer=rigel v4`，metadata 明写 earlier demo），
不是 `demo.gracia.ai/playcanvas.html` 那套 2026 新 4DGS。

---

## 2. "避免视频和残次品"——能验证到哪一层

用户最在意的是别下到"视频伪装成 4DGS"或"残缺数据"。分层说明：

| 层级 | 能否验证 | 结论 |
|---|---|---|
| **容器完整性** | ✅ 能 | 每个 chunk 有 `SANT\x01` 头、Range 声明长度校验、`.part` 无残留；`verify/check_gracia_all_demos.py` G1~G3 已锁 |
| **不是裸视频文件** | ✅ 能 | chunk 不是 `.mp4/.webm`，是 Gracia 私有压缩容器（头 `SANT\x01`）；页面里的 `.mp4`（movementScheme）是 UI 动效，不是资产 |
| **是真 4DGS（逐点高斯参数）** | ❌ **不能** | `mint v6` 是私有压缩流，头是纯二进制（无 ASCII 关键词），我解不出 pos/motion/σT；行业资料说 2026 Gracia 用关键帧+delta 4DGS，但这是格式层陈述，不是逐点证据 |
| **可直接进自研引擎渲染** | ❌ 不能 | 没有公开解码契约，不能假装支持 |

**所以对我已下载的 5 个 demo，诚实标签是**：
> "Gracia 官方真实采集体积数据的**老格式私有流**，容器完整、非裸视频，但**不是我能验证的逐点 4DGS**，不能进自研引擎。"

---

## 3. 真正可实证的真 4DGS（本地已有）

如果用户要的是"能证明是真高斯、能在自研引擎渲染、不是视频"的资产，本地已有 4 个：

| 资产 | 点数 | 实证 |
|---|---:|---|
| wedding HQ | 800,000 | `.c.ply` 逐点解出 pos/quat/scale/RGBA/motion/μt/σT；ONNX 契约 `gaussian_f16[N,10]+color_sh[N,48]` |
| rocket HQ | 425,960 | 同上，`--zero-motion`（相机主导） |
| cat HQ | 800,000 | 同上，逐点运动 79.8% |
| timtalk HQ | 800,000 | 同上，逐点运动 81.7% |

这些**不是视频、不是残次品、不是老格式**——数据源、解码、转码、离线投影四重取证齐备。

---

## 3.5 合规替代已完成：5 个 demo 全量本地化（2026-11-16）

补下了 Singer / Juggler / Doctor，5 套全部落盘：

| demo | chunk 数 | 体积 | 来源 |
|---|---:|---:|---|
| Singer（Amy May 4 分钟演出） | 128 | 1,401 MB | 公开 demo token |
| Juggler（Radiant Images） | 10 | 273 MB | 同上 |
| Doctor（AdventuryXR） | 32 | 318 MB | 同上 |
| Cycling | 29 | 312 MB | 同上 |
| Fashion | 16 | 180 MB | 同上 |

**合计 215 chunk / 2,487 MB**，`verify/check_gracia_all_demos.py` 5/5：全部 `SANT\x01` 头、长度校验通过、无 `.part` 残留、metadata 全为 `mint v6/rigel v4`。

**一个不能当结论的线索**：Amy May header（244,440 B）里有个 u32=244440，chunk0 大小 11,113,661 B，`chunk/244440 ≈ 45.5 B/元素`——数量级与高斯参数（pos+scale+quat+color ≈ 44–48B）吻合。**但这只是数量级巧合，不是证据**：没有官方字段契约，解不出 pos/motion/σT，因此**不升级判断**，仍按「老格式私有流」标注，不贴「逐点真 4DGS」标签。

## 4. 后续若要 store 资产的正道

1. 用户在 gracia.ai 登录，拿到有权限的 API key / 购买授权；
2. 用授权调 store API 或官方导出（`.mint` 或 PLY 序列，`itechguides.com` 资料提到 Gracia 支持 `.mint` / PLY sequence 交付）；
3. 拿到 PLY 序列后走 `tools/4dgs/sequence_fit.py` → `.4dgs` → 自研引擎（L1 拟合，≥12 帧）。

**不写、不跑针对 Gracia store 的抓取器**——它是登录/授权制商业平台，与 4DV 公开 demo CDN 性质不同。
