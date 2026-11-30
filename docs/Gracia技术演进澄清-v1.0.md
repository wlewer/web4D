# Gracia 技术演进澄清（v1.0 · 2026-11-16）

> 起因：用户截图 `demo.gracia.ai/playcanvas.html`（红裙模特 + Street Dome）问"这里面的高斯是啥技术"。
> 项目旧结论是「Gracia `.mint` = 神经体渲染、非高斯」，与 2026 年行业资料「Gracia = 真 4DGS」冲突。
> 结论：**两者都对，但对应不同年代的产品**——不能再用旧结论覆盖新 demo。

---

## 0. 一句话结论

| 时间 | Gracia 技术 | 本地对应 | 是否高斯 |
|---|---|---|---|
| **2024（本地镜像的那份）** | `.mint` v6 / `rigel` v4，`SANT\x01` 分片 + AI 推理解码 | `runtime/gracia/stream/ff1425ae…/`（16 chunks × 11MB = 180MB，红裙 "Vivid & Translucent 2.0"） | ❌ 旧结论成立：神经体渲染，非高斯 |
| **2026（用户截图的 PlayCanvas demo）** | 真 **4DGS**：关键帧 + motion delta 流式编码，~80Mbps / 200K splats 每帧；PlayCanvas 官方集成 `@gracia/web-sdk` | `demo.gracia.ai/playcanvas.html`（本页） | ✅ **是真高斯 4D** |

---

## 1. 证据链（两边都取证，不靠印象）

### 1.1 本地旧 demo（2024）：确实非高斯

- `runtime/gracia/stream/ff1425ae…/metadata.json`：
  ```json
  "fileType": {"type":"mint","version":6},
  "renderer": {"type":"rigel","version":4}
  ```
  分片头 `SANT\x01`，`header.json` 是 base64 二进制块（rigel 网络/帧索引映射），`GraciaWebCore.js` 做 AI 推理。
- 内容标题 `"Vivid & Translucent 2.0"`、描述 "our earlier demo, retrained to push quality further"——**earlier demo**，即老一代。
- 判定来自 `docs/4DGS研究格式-v1.0.md:93-119`（经本地文件取证），**对这份资产有效**。

### 1.2 2026 年新 demo：已经是真 4DGS

行业资料（2026-11-16 WebSearch/WebFetch 取证）：

- **radiancefields.com/4d-gaussian-splatting**（更新 2026-08-01）：
  > "Gracia streams codec style splat sequences (keyframes plus motion deltas). 4DV.ai instead tracks Gaussians continuously through time..."
  > "Gracia streams at ~80 Mbps for full quality (120,000 splats per frame) with a 17 Mbps economy mode."

- **radiancefields.com/gracia-introduces-a-world-reconstruction-model**（2026）：
  > "Gracia's codec now carries 200K splats per frame at 75 Mbps"
  > "The Web SDK plugs into React, Three.js and **PlayCanvas**"

- **PlayCanvas 官方（LinkedIn, Will Eastcott）**：
  > "Gracia AI's 4D Gaussian Splats are now officially integrated with the open-source PlayCanvas Engine"
  > 支持动态重打光、投影阴影、与静态 splat/网格混合场景。

- **heise.de（2026）**："Gracia AI is one of the pioneers" of streaming dynamic Gaussian splats，三个 demo 含 4 分钟音乐演出。

用户截图的 URL `demo.gracia.ai/playcanvas.html` 正是这个 PlayCanvas + Web SDK 官方集成 demo（界面上有 `SCENE / Fashion`、`ENVIRONMENT / Street Dome`）。**红裙模特是真 4DGS 体积视频，不是神经体渲染帧。**

---

## 2. 为什么会出现"看起来矛盾"

同一个品牌在两年间换了两次表示：

1. 2024：`mint v6 / rigel v4` 学习式神经渲染——当时"非高斯"判断正确；
2. 2026：`@gracia/web-sdk` 流式 4DGS（关键帧 + motion delta）——现在是高斯。

项目旧文档写于 2025-11（当时本地镜像的是 2024 demo），**结论没过期，只是适用范围要收窄到"本地那份旧资产"**。任何新接的 Gracia demo 不能先假设"非高斯"，必须按 4DGS 处理。

---

## 3. 对本项目的影响

| 决策点 | 旧结论 | 新结论 |
|---|---|---|
| 本地 `runtime/gracia` iframe 兜底 | 保留，标"原厂·非高斯" | **保留标签，但注明"2024 旧版 mint v6 资产"** |
| 新 Gracia PlayCanvas demo | — | 是真 4DGS，但 Web SDK 私有编码，无公开 PLY/SPZ 导出；只能 iframe 借壳或研究其流格式 |
| 能否转自研 ONNX | ❌ 范式不兼容 | 旧资产仍 ❌；新 4DGS 格式理论上可映射，但**没有公开解码契约**，不可假装支持 |
| 合规 | 第三方闭源，仅本机验证 | 不变 |

---

## 4. 这 5 个 demo 能拿到本地吗？——能，但拿到的是老格式（2026-11-16 实测）

用户追问："真的高斯那么可以拿到本地吗？这里面有好几个。"

**实测结论**：官方 demo 接口 `market.gracia.ai/api/v1/streaming/content/<streamingId>` 仍可访问（旧 `X-VIEW-TOKEN` 有效），`/chunks?indexes=0,1,2…` 实时签发带 token 的下载 URL，`streaming-storage.gracia.ai/<id>/<n>?token=…` 支持 Range 分片（HTTP 206 + `Content-Range`），分片头 `SANT\x01`。

`demos.all.json` 里 5 个 demo 全部可达：

| label | streamingId | 内容 | 格式 |
|---|---|---|---|
| Singer | `784c5fd3…` | **Amy May** 音乐演出（行业资料称 150 万播放） | mint v6 / rigel v4 |
| Juggler | `236b8935…` | Radiant Images 杂耍 | mint v6 / rigel v4 |
| Doctor | `70e1cf71…` | AdventuryXR 医生 | mint v6 / rigel v4 |
| Cycling | `9f83632d…` | Put the Wheels in Motion 2.0 | mint v6 / rigel v4 |
| Fashion | `ff1425ae…` | Vivid & Translucent 2.0（本地已有） | mint v6 / rigel v4 |

**但关键诚实点**：这 5 个的 metadata 全部是 `fileType=mint v6 / renderer=rigel v4`——**是 2024 老格式**，不是你截图 `playcanvas.html` 那套 2026 新 4DGS 流。PlayCanvas demo 走 `@gracia/web-sdk` 的另一套会话/签名链路，本地老 token 拿不到它的数据。所以：

- ✅ 能拿到本地的是 **5 套老格式流**（每套 ~180MB，共约 900MB），可做本地播放/格式研究；
- ❌ 拿不到你截图那套新 4DGS 的原始 splat 数据（无公开导出，且厂商流是私有的）；
- 不要把下载到的老资产标成"新 4DGS"——验收器 `verify/check_gracia_all_demos.py` G4 专门锁这条（阴性对照：假设新格式必红）。

工具：`runtime/gracia/tools/fetch_all_demos.py`（Range 4MiB 分片 + `.part` 续传 + 长度校验，token 从 `tools/view_token.txt` 现读，不硬编码进脚本）。

**慢链路两个真坑（v1.1 实录）**：
1. **签名 URL 会过期**：`/chunks?indexes=N` 返回带短时 token 的 URL，一次性预取全部 25 条 URL 后逐个下载，前 13 个成功后剩下的全 403（下载耗时 8 分钟，早期签名已失效）。修复：**每个 chunk 下载前重新签一条新 URL**，失败时重签最多 2 次。
2. **批量 indexes 有上限**：`indexes=24,25,…,31` 返回 HTTP 400，但**逐个** `indexes=24/25/…` 都 OK（Cycling 到 29 左右，`indexes=30` 才 400）。修复：枚举改为逐个探测，连续 2 次空响应才判定结束。这与 4DV 单次分页清单的做法不同，不能照搬。

## 5. 诚实边界

- 我没有解码 2026 年 Gracia 私有流的内部字节，无法断言它和 4DV `.c.ply` 字段一一对应；"是真 4DGS"来自厂商与行业资料的**格式层陈述**。
- 本地旧 `mint v6` 资产的"非高斯"判断仍有效，不要删掉相关文档，只需加适用日期限定。
- 获取/grabbing 两家公开 demo 资产只做本机技术研究，不商用、不再分发。
- 老 token 有 expiry（`view_token.txt` 内 JWT 的 `exp`），过期需从官方 demo 页面重新取，脚本会报 401/403。
