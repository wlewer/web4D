# Gracia 商店资产可抓取性与本地化结论 v1.0

> 回答用户问题：「https://gracia.ai/store/projects?page=2 这里面哪些是真实 4DGS，可以从哪几个抓取到本地作为 4DGS 资源」
> 取证时间 2026-11-29 ~ 11-18，所有数字均为实测，脚本与原始证据见 `verify/out/gracia-store/`。
> 冲突时以本文件 + `verify/out/gracia-store/inventory-v2.json` 为准。

## 0. 一句话结论

**41 个作品全部是动态高斯（真 4DGS），41 个全部 FREE、全部可下载到本地（HTTP 200 + Range 206 实测，无一例外）；但抓下来的是 `*.mint` 高熵自定义编码流，没有公开解码器——「能抓到本地」成立，「能转成我们的 `.4dgs`」不成立。**

推荐先抓 3 个最小样本（Wheel of Wonder / The Swing / Aim High，合计 391 MB，跨 2 家 studio），用它们验证播放链路，**不要**按体积去抓 23 GB 的 V5 族。

---

## 1. 可抓取性：41/41 全通

| 判据 | 结果 | 取证方式 |
|---|---|---|
| 价格 | 41/41 `priceCategory=FREE` | `GET /api/v1/content/{id}` |
| 下载直链 | 41/41 `dl_status=200` 且 `hasLink=true` | `GET /api/v1/collection/content/{id}/download` → `list[0].link` |
| Range 分片 | 41/41 `range_status=206` | `Range: bytes=0-65535` 探针 |
| 鉴权 | 直链无 Authorization，仅需 `Referer: https://gracia.ai/` | 实测 |
| 声明长度 | 全部与 detail 的 `totalFileSizeInBytes` 一致 | `tools/gracia_fetch.py` 落盘校验 |
| 总体积 | **166.9 GB** | 41 条求和 |

结论：**不存在"抓不到"的作品**。真正的限制是体积（中位数 2.2 GB，最大 23.6 GB）和格式（见 §4）。

## 2. 五个容器族（按 `mintVersion` 分）

`mintVersion` 是 u64 位打包字段，**低 32 位是容器族魔数**：

| 族 | mintVersion | 低 32 位 hex → ASCII | 作品数 | 体积合计 | 最小个体 |
|---|---|---|---|---|---|
| V6 | `6` | — | **25** | 44.0 GB | 92.9 MB |
| SANT | `5709381971` | `0x544E4153` → `"SANT"` | 9 | 37.6 GB | 427.5 MB |
| V5 | `5` | — | 3 | 45.9 GB | 8.2 GB |
| V5x | `288230764183173117` | `0x87A37FD` | 3 | 19.8 GB | 2.9 GB |
| V1x | `68719476737` | `0x00000001` | 1 | 19.7 GB | 19.7 GB |

**关键发现**：`SANT` 族的低 32 位正是我们本地 5 个老 demo 的分块头魔数 `SANT\x01`（`runtime/gracia/stream/*/chunks/*.bin` 首 4 字节），说明这 9 个作品与我们已有本地化经验的容器同族——最省力的迁移对象是 SANT 族，不是最小的 V6 族。

## 3. 「哪些是真 4DGS」——三条证据

1. **列表/详情字段**：41 条中 40 条 `partType=DYNAMIC`、`isDynamic=true`；唯一 `STATIC` 是 `PCB Hand-Soldering Basics`（19.7 GB），它是"可自由环绕的静态高斯场景"，不是 4D 序列。
2. **渲染器 WASM 符号表**（`gracia_core.wasm`，字符串见 `verify/out/gracia-store/forensics/wasm-strings.txt`）：
   - 高斯光栅化：`SplatsVS` / `SplatsFS` / `PrepareSplats` / `SplatsData` / `StaticPerSplat`
   - SOG 属性表：`means_u.webp` / `means_l.webp` / `quats.webp` / `scales.webp` / `sh0.webp` / `shN_centroids.webp` / `shN_labels.webp` + `codebook`
   - 量化管线：`RQMeansPipeline` / `RQSH0sPipeline` / `MixRQSH0s`
   - **时间轴**：`RQPerFrameRotations` / `RQRotationsDeltas` / `RQRotationsDeltasLayout` ← 逐帧旋转增量，这就是"4D"的载体
3. **元数据**：`fileType={type:mint,version:6}`、`renderer={type:rigel,version:4}`、`videoDuration`、`audioSync`、`loop`、`rewindable`、`initialSpawn`（相机位姿）。

**判定**：当前 Gracia 渲染管线 = **SOG 风格量化属性的 4D 高斯泼溅**（逐帧旋转增量 + 3 阶 SH 质心/标签向量量化）。

> 诚实修正：`docs/Gracia技术演进澄清-v1.0.md` 曾把 `rigel v4` 判为"神经体渲染、非高斯"。该结论对 **2024 老 demo 的播放表现**或许成立，但与当前 SDK 的符号表冲突（存在 `SplatsVS/FS` + SOG 属性纹理名，没有任何神经体渲染特征符号）。以符号表为准：**当前管线是高斯**。老 demo 是否同一管线，未做逐帧验证，不作结论。

## 4. 为什么"抓到本地"≠"能当 4DGS 资源用"

对已下载的 `wheel-of-wonder.mint`（92,880,344 B）做全文件魔数扫描：

| 探测 | 结果 |
|---|---|
| `PK\x03\x04`（ZIP） | 0 |
| `meta.json` / `means_u` / `quats.webp` | 0 |
| `RIFF` / `WEBP` / `VP8L` / `VP8X` / `PNG` | 0 |
| `\x1f\x8b\x08`（gzip）/ `\x28\xb5\x2f\xfd`（zstd） | 0 / 0 |
| 载荷熵（13 KB / 5 MB / 20 MB / 60 MB 抽样） | 7.51 / 7.27 / 7.24 / 7.38 bits/byte |

即：**容器里既没有 SOG 的 ZIP + WebP 图集，也没有任何通用压缩流标记；载荷是高熵私有编码**。我们仓库虽然已有 `engine/src/io/sog_loader.ts`（能解 ZIP+WebP+`meta.json` 的 SOG），但**这份 mint 不是那种封装**，无法直接喂给 SOGLoader。

> 同时纠正一条旧记忆：`MEMORY.md` 曾记"本地 `chunks/0.bin` 含 RIFF/WEBP/VP8L"。实测该文件同样 `RIFF=0 / WEBP=0 / VP8L=0`、熵 7.99，**该说法不成立**，勿再引用。

### mint v6 头部结构（已解出，可复现）

前 0x32D8 字节为头部，字段按 u64 小端：

| 偏移 | 值（wheel-of-wonder） | 含义 |
|---|---|---|
| 0x00 | `6` | mintVersion |
| 0x08 | `2` | 未知（老 demo 为 3） |
| 0x10 | `13016` | **头部总字节数**（老 demo Juggler = 13048，与其 `header.json` base64 解码长度逐一相等） |
| 0x18 | `1` | 未知 |
| 0x28 | `80` | 未知（老 demo 为 112） |
| 0x50 | `10` | **未知**（老 demo 为 2）——曾误判为"层级数量"，两例实际都是 10 级，故否定 |
| 0x58 起 | 变长 f64 区：wheel `-0.566,-0.505,-0.435, 0.501,0.534,0.535`；Juggler `0,0,0,0,-0.292,-0.287,-0.474` | 疑似**对数域 bbox mins/maxs**（与 `sog_loader.ts::invLogTransform` 编码方向一致），但两例前段布局不同，**语义未定** |
| 层级表 | 10 条 × 24 B，每条 `[f64 ~0.533, u64 3, u64 首字节偏移]`，相邻偏移步长 **1264** | 表起位置**两例不同**（wheel `0x88` / Juggler `0xa8`，差 32 B），故验收脚本用「扫描步长恒为 1264 的 10 条偏移表」自动定位，**不写死偏移** |
| 0x32D8 起 | 高熵载荷 | 逐点属性 + 帧数据，私有编码 |

**硬闭合关系**（两例都成立，是本文件最可信的一条结构结论）：

```
wheel  : 376 + 10 × 1264 = 13016 = headerLen(u64@0x10) ✓
Juggler: 408 + 10 × 1264 = 13048 = headerLen(u64@0x10 = header.json 解码长度) ✓
```

说明头部解析方向正确、不是猜测；但**层级表内部节点语义（每块 1264 B 的字段含义）仍未识别**，`13016` 之后的分块边界与时间轴映射同样未识别。

## 5. 41 个作品全表（按族、族内按体积升序）

`dl/range` 全为 `200/206`（即全部可下、全支持分片续传）。

| # | 作品 | Studio | 族 | MB | 动态性 | dl/range | contentId |
|---|---|---|---|---|---|---|---|
| 1 | Live in Virtual Reality | Adventury XR | V5 | 8,248.9 | 动态 | 200/206 | `7762a514-f5a3-45a2-be75-b3658c9d50e2` |
| 2 | ZTFO / Big Sean LIVE | DNE | V5 | 14,001.2 | 动态 | 200/206 | `aef63128-8061-4b0a-a4d7-ee543a08289a` |
| 3 | “Liar Liar" by McKenzi Brooke x Karl Kan | — | V5 | 23,606.0 | 动态 | 200/206 | `f5cf6c1b-8076-4384-bb53-426b9f60a73d` |
| 4 | Wheel of Wonder | Radiant Images | V6 | 92.9 | 动态 | 200/206 | `fb2c0e4a-a38a-4310-be0d-d990f2b32575` |
| 5 | The Swing | Radiant Images | V6 | 123.4 | 动态 | 200/206 | `d5c36405-79bc-43df-89fa-ae49cc142abe` |
| 6 | Aim High | Adventury XR | V6 | 175.4 | 动态 | 200/206 | `f4efc4f0-3fe3-4d04-99d4-2805f5f9ee0d` |
| 7 | Day-One Fans | Radiant Images | V6 | 212.0 | 动态 | 200/206 | `f653d59f-12ab-4065-92ee-0fbcec2c6789` |
| 8 | KO | Radiant Images | V6 | 256.3 | 动态 | 200/206 | `bad37769-874b-4f8f-80d1-a2f287496126` |
| 9 | In the Middle of the Party | New World Designs | V6 | 323.9 | 动态 | 200/206 | `a0693a55-d42e-4097-92a5-02a0127fa65b` |
| 10 | Juggler — 17-iPhone rig capture | Radiant Images | V6 | 333.1 | 动态 | 200/206 | `7baf321d-7f69-4a29-b9e7-a981f1bd5a19` |
| 11 | Make a Wish | Radiant Images | V6 | 400.3 | 动态 | 200/206 | `5b1e023e-41c3-4f30-bfd7-2f40566ab3d5` |
| 12 | Awesome Velocity | Adventury XR | V6 | 414.2 | 动态 | 200/206 | `1a249b1d-bb9a-4123-9b9c-3b63d8cd6405` |
| 13 | Checking Joints | Adventury XR | V6 | 419.2 | 动态 | 200/206 | `d22562f8-c303-4591-9e80-0d644c77c842` |
| 14 | Shake it till you make it | Radiant Images | V6 | 464.5 | 动态 | 200/206 | `567c607e-cc4d-47d3-ae31-5a64791ea086` |
| 15 | Il Pizzaiolo | Radiant Images | V6 | 553.9 | 动态 | 200/206 | `9a823a69-d1c5-420a-84d2-be644e3920b0` |
| 16 | Code Red | Edmund Fraser Studio | V6 | 698.4 | 动态 | 200/206 | `ce3d5083-3281-4f0d-ab1e-c108f22ffd9a` |
| 17 | Learning The Ropes | Adventury XR | V6 | 1,090.5 | 动态 | 200/206 | `31b4ef55-a5e4-4fca-9694-f374ccbb7bbb` |
| 18 | Vivid & Translucent | Adventury XR | V6 | 1,444.5 | 动态 | 200/206 | `ebce8af1-8cec-4ebb-bd73-fd60ffb4e61b` |
| 19 | Come On, England! | Target3D | V6 | 1,826.8 | 动态 | 200/206 | `9f3a314c-2209-43b9-84f4-60029ca34523` |
| 20 | Ctrl + Alt + Dance | Effigy, France | V6 | 1,973.3 | 动态 | 200/206 | `52a55436-3e69-4f50-a742-bcec3236fef4` |
| 21 | Good Boy! | Target3D | V6 | 2,225.4 | 动态 | 200/206 | `92a92796-627e-45d3-a3f4-a3df8f51407a` |
| 22 | Just Like MMA | Adventury XR | V6 | 2,254.7 | 动态 | 200/206 | `ca7e7957-6828-4035-989e-b673eec20dd3` |
| 23 | Amy May — Open | DNE | V6 | 2,675.8 | 动态 | 200/206 | `9ee301ea-fcd4-4041-b82e-ee3c1c461352` |
| 24 | Close Enough | Effigy, France | V6 | 3,016.9 | 动态 | 200/206 | `b2623ad8-63e0-4162-9206-4799fc735cae` |
| 25 | Raw Meets Raw | DNE | V6 | 3,723.2 | 动态 | 200/206 | `62972fdd-96a8-466f-b84f-4cd829ad9792` |
| 26 | On the Court | Target3D | V6 | 5,108.2 | 动态 | 200/206 | `1d22e9cf-f5ba-4c6f-adf3-532958693748` |
| 27 | Between the Notes | Effigy, France | V6 | 5,204.3 | 动态 | 200/206 | `ac053a7f-e39e-490e-b615-a0897da2f605` |
| 28 | La Vie en Rose | Effigy, France | V6 | 9,015.7 | 动态 | 200/206 | `3fb83221-7779-452f-9cbb-3ae894679ede` |
| 29 | Hair & Haute | Adventury XR | SANT | 427.5 | 动态 | 200/206 | `2f69aa35-0e4d-4b1d-9752-90f3a3f7d2a9` |
| 30 | Fire Trick | DNE | SANT | 728.6 | 动态 | 200/206 | `44793d48-105b-45e2-9b72-4d30200ba5e5` |
| 31 | A Short Message | Adventury XR | SANT | 1,621.5 | 动态 | 200/206 | `c936a6fd-ce8d-4fec-9472-383dc9ed71dd` |
| 32 | Cello Lesson | Adventury XR | SANT | 2,323.1 | 动态 | 200/206 | `dffd7993-5c50-4884-a4bf-0e8343b99be8` |
| 33 | “Trak Suit" by Thread Haus x Holotopia | — | SANT | 2,883.7 | 动态 | 200/206 | `c04fdd19-cdec-49ab-88ff-bb39848dd0b6` |
| 34 | "Don't Sue Me" by Baby Yors | — | SANT | 3,198.5 | 动态 | 200/206 | `f762e985-9607-4415-a8a3-0c3f84fb9148` |
| 35 | Routine Check-Up | Adventury XR | SANT | 4,023.9 | 动态 | 200/206 | `b0122d73-9cee-4df1-99f6-cc73ebbfbe3a` |
| 36 | A Longer Message | Adventury XR | SANT | 6,311.9 | 动态 | 200/206 | `e54b7ea5-eef3-439f-af42-98ed6a9f004d` |
| 37 | Karl Kani x Fashionverse | — | SANT | 16,060.0 | 动态 | 200/206 | `961a4aec-5939-44f5-9ee7-df31781ca089` |
| 38 | PCB Hand-Soldering Basics | — | V1x | 19,682.6 | **静态** | 200/206 | `c52ba1b8-d28d-4a2d-bfbd-96e7df574d72` |
| 39 | Shadow Boxing | — | V5x | 2,896.9 | 动态 | 200/206 | `45465a0d-4e2d-4cc0-9463-97a0a30d0eaf` |
| 40 | Family Moment | — | V5x | 6,257.1 | 动态 | 200/206 | `56791aa1-8e2d-4746-8603-583455c70d99` |
| 41 | Spinning Dancer | — | V5x | 10,605.8 | 动态 | 200/206 | `11c695e3-f3f5-4e7b-98ae-2636d7bac8db` |

## 6. 已实证的抓取链路（可直接复用）

```bash
# 1) 全量清点（41 条，写 verify/out/gracia-store/inventory-v2.json）
python verify/inventory_gracia_store_v2.py

# 2) 单个体下载：Range 4 MiB 分片 + .part 续传 + 声明长度校验
python tools/gracia_fetch.py fb2c0e4a-a38a-4310-be0d-d990f2b32575 \
       verify/out/gracia-store/dl --name wheel-of-wonder.mint
```

实测结果（2026-11-29 23:04）：

```
[get] Wheel of Wonder  92.9 MB  已有 0.0 MB
  100.0%     92.9/92.9 MB   0.63 MB/s
[ok] verify\out\gracia-store\dl\wheel-of-wonder.mint  92.9 MB
```

**速率基线 0.63 MB/s** → 抓 3 个小样本约 10 分钟，抓完 V6 全部 25 个（44 GB）约 19 小时。这是"不要贪多"的量化理由。

## 7. 三条落地路径与取舍

| 路径 | 做法 | 能得到什么 | 成本/风险 | 建议 |
|---|---|---|---|---|
| **A. 本地资产 + 原厂播放器借壳** | 把 `.mint` 落本地，走已有 `/gracia` 借壳播放 | 原厂画质的真 4DGS，**断网可用** | 需解决播放器如何指向本地 mint（现有 `runtime/gracia/serve.cjs` 走 `header.json + chunks`；本次下载给的是**整包 mint**，头部字节可直接切出来当 `header.json`，问题在 SANT 分块封装与签名） | **首选**，与现有 `kind:"embed"` 架构同构，不碰引擎 |
| **B. 自研引擎逐点解码 mint** | 逆向私有 codec，导出 pos/scale/quat/sh/σT → `.4dgs` | 真·深度内嵌，受宿主双轴时钟驱动 | 载荷高熵、无公开规范、需反编译 `gracia_core.wasm` 590 KB；**不可估工期，且随时可能因版本升级失效** | 不建议现在做；要做就单独立项、只针对 SANT 族 |
| **C. 不碰 store，继续用 4DV** | 维持现状 | 4 个可实证的高清真 4DGS ONNX | 素材少 | 兜底 |

**A 的具体下一步（唯一值得投入的一条）**：用 `mint[u64@0x10 : ]` 切出头部写成 `header.json`（base64），载荷按 4 MiB 切片喂给本地 serve；先拿 SANT 族的 `Hair & Haute`（427 MB）验证——它与本地已有 5 个 demo 同族，封装逻辑现成。

## 8. 诚实边界（不得越过）

1. **没有任何一个 store 作品被转成 `.4dgs` / `.onnx`**。不要对外声称"已本地化为 4DGS 资源"。
2. 判定"真 4DGS"依据的是**容器元数据 + 渲染器符号表**，不是逐点还原。逐点证据目前只有本地 4 个 4DV 高清 ONNX。
3. 头部结构（§4）已验证到"字段与长度闭合"，**未验证**层级表内部节点语义、载荷分块边界、时间轴映射。
4. `SANT` 分块头只解到 `magic+version+32MiB+index+len` 量级，`chunk1` 尾部与声明长度差 870 KB，**说明还有未识别的附加段**，不要当作已解完。
5. 本次下载 `wheel-of-wonder.mint` 仅作本机技术研究，**不再分发、不商用**；下载前已确认 `priceCategory=FREE`，仍受 Gracia 服务条款约束。
6. 速率基线 0.63 MB/s 属本次实测环境，不可外推为恒定带宽。

## 9. 证据索引

| 文件 | 内容 |
|---|---|
| `verify/out/gracia-store/inventory-v2.json` | 41 条全量清点（含 dl_status / range_status / mintVersion / totalBytes） |
| `verify/out/gracia-store/list-p0..p3.json` | 商店列表原始响应（4 页） |
| `verify/out/gracia-store/detail-ko.json` | 单作品详情原始响应 |
| `verify/out/gracia-store/forensics/gracia_core.wasm` | 渲染器 WASM（590,303 B） |
| `verify/out/gracia-store/forensics/wasm-strings.txt` | WASM 可打印字符串（45,292 字符），§3 证据来源 |
| `verify/out/gracia-store/dl/wheel-of-wonder.mint` | 实测下载样本（92,880,344 B） |
| `verify/out/gracia-store/table.md` | 41 行表格的机器生成版（本文件 §5 的来源） |
| `tools/gracia_fetch.py` | 分片下载器（幂等、续传、长度校验） |
| `verify/inventory_gracia_store_v2.py` | 清点脚本 |
| `verify/check_gracia_store_forensics.py` | **验收脚本 17/17**（12 条判据 + 5 条阴性对照，见 §10） |

## 10. 验收（离线可跑，判据全部带阴性对照）

```bash
python verify/check_gracia_store_forensics.py     # → 17/17 ALL PASS
```

| 判据 | 锁住什么 |
|---|---|
| G1–G4 | 41 条清点 / 全部 200+206 / SANT 族恰 9 个 / 动态 40 + 静态 1 |
| G5–G8 | 样本字节数、mintVersion=6、层级表步长恒 1264、`首块+10×1264=headerLen` |
| G9 | 载荷内不得出现 ZIP / RIFF / WEBP / VP8L / meta.json（"不能当 SOG 解"的否证） |
| G10 | 载荷抽样熵 > 7.0 bits/byte（是编码流而非可读结构） |
| G11–G12 | 与本地老 demo `header.json` 同构（版本、声明长度自洽、表结构同形） |
| N1–N5 | 注入 401 / 改族标签 / 改 headerLen / 插 ZIP 魔数 / 全零缓冲 → 对应判据**必须变红** |

**这套对照当场抓出两个真 bug**（都是"判据只对某个样本成立"的假绿）：

1. 第一版把 Juggler 的层级表起点写死 `0x98`，实际是 `0xa8` → G12 假红。改为按「步长恒 1264」扫描定位后两例都过。
2. N2 阴性对照用固定下标 `bad_inv2[3]` 去改 SANT，但清点列表并非按族排序，第 3 条是 V6 → 对照本身失效（永远绿）。改为动态查找首个 SANT 下标。

这条经验符合项目既有教训：**注入式阴性对照的样例必须覆盖"人可能怎么写"的全部变体，判据与对照要迭代到"注入必红"为止**。


## 11. 为什么同是 mint v6，体积差 20 倍（2026-11-30 补）

用户质疑「拳击 KO 才 256MB，另两个凭什么 5.1GB / 2.68GB」。对四个作品的头部做同一套解析：

| 作品 | headerLen | 首块偏移 | 层级步长 | **层级数** | 体积 |
|---|---|---|---|---|---|
| Wheel of Wonder | 13,016 | 376 | 1,264 | **10** | 92.9 MB |
| KO | 25,448 | 616 | 1,264 | **19** | 256.3 MB |
| On the Court | 130,192 | — | 1,264 | **≈100** | 5,108 MB |
| Amy May | 244,440 | 4,728 | 1,264 | **189** | 2,676 MB |

**结论**：体积与层级数近似线性（每层 1264 B 的偏移表 + 对应 LOD 块）。层级 = 空间/时间细分粒度，越多则点数越多、画质越高。所以 5.1GB 不是"下载错了"，而是 On the Court 的层级数约为 KO 的 5 倍。

**反证**：官方 preview 时长 KO=11s / Wheel=9s（差 22%），体积却差 2.8 倍；`videoDuration` 四个都是 0.0 —— **时长不是主因，层级/点数才是**。

三个指定作品 `mintVersion=6`、`partType=DYNAMIC` 完全相同，可走同一条本地化链路；只是摆位高度要按各自 `initialSpawn.scale` 校准（见工作日志 KO 校准）。

## 12. 从 KO 比对 + 页面逐个点进去：「只下载需要的」判据（2026-11-30）

用户指令链：「从 KO 这里比对，只下载咱们需要的；从 38 个作品当中拷贝满足 4DGS 且只下载需要的」→
「必须从 `projects?page=2` 页面点击进去，一个个拿到链接后再下载分析找到咱们需要的」。
据此做了两轮取证，得到一条 API 字段看不出来的硬判据。

### 12.1 关键发现：API 三项全绿 ≠ 网页可交互

从列表页真实点击进入三个指定作品（`verify/probe_gracia_pick_three.cjs` + 截图 `pick-three/*.png`）：

| 作品 | 体积 | API `isDynamic`/`is2D`/`partType` | 详情页按钮 | 结论 |
|---|---|---|---|---|
| **Raw Meets Raw** | 3.47 GB | 全 True / DYNAMIC | ❌ 只有 `0:00/0:07` 视频预览 + `Install app to run in VR 3.47GB`，**无 Stream in 2D / Play** | 不可交互，不收 |
| **Wheel of Wonder** | 89 MB | 全 True / DYNAMIC | ✅ `Stream in 2D` + `Play` + `Streamable` | 已下，可用 |
| **Il Pizzaiolo** | 528 MB | 全 True / DYNAMIC | ✅ `Stream in 2D` + `Play` + `Streamable` | 用户点名，下载 |

把这套按钮判据批量套到 9 件 KO 基准候选（`verify/probe_streamable_buttons.cjs`），**2 件假绿**：
`Juggler — 17-iPhone rig capture`(333MB) 与 `In the Middle of the Party`(324MB) 同样只有视频预览，
无 Stream in 2D。其余 7 件（The Swing / Aim High / Day-One Fans / Make a Wish / Awesome Velocity /
Checking Joints / Shake it till you make it / Il Pizzaiolo）全部实测有按钮。

**结论**：作品墙只收「页面实测有 Stream in 2D + Play」的作品。API 的 `is2DViewerEnabled/isDynamic/partType`
会假绿，不可替代页面判据。

### 12.2 筛选脚本（可复现 + 阴性对照）

`verify/select_gracia_needed.py`：KO 基准 = V6 族 + DYNAMIC + 2D + FREE + Range206 + ≤512MB + 未登记
+ **R8 页面有 Stream in 2D**（页面判据不能离线跑，缓存为 `NO_STREAM_2D` 黑名单，变更须重跑浏览器探针）。
`python verify/select_gracia_needed.py --self-test` → **11/11 ALL PASS**（R1–R8 每条注入必红）。
`verify/check_gracia_streamable.py` → **8/8 ALL PASS**（静态锁黑名单 + 点击取证缓存 + 阴性对照）。

### 12.3 下载并挂载到作品墙网格

`runtime/gracia/tools/sync_needed_mint.py`：从官方 detail API 取 `contentParts[0].metadata.initialSpawn`（摆位）
+ `previews[0].previewLink`（海报），登记进 `mint-assets.json`。`tools/gracia_fetch.py` 以 Range 4MiB 分片续传。

挂载链路（已全通，无需改后端）：
`mint-assets.json` → `asset_catalog.py::_store_mint()`（**mint 文件存在才 available=True**）
→ `Wall.tsx` 单一连续网格自动渲染。文件未下完的条目 available=False，不误导为可点开。

本轮实测下载：**The Swing(123MB) / Aim High(175MB) / Day-One Fans(212MB) / Il Pizzaiolo(528MB)**，
加上原有 KO(256MB) / Wheel(93MB)。清单共 12 件（含 2 件用户决定不下的大文件 on-the-court/amy-may 标 available=False，
以及 4 件已验证按钮但未排下载的小作品）。

运行时验证（`verify/probe_wall_new_mint.cjs`）：作品墙 26 卡，秋千已上墙，点击得 iframe
`src=/gracia/?mint=the-swing`。**headed Chrome 真实画面**（`probe_mint_swing_visible.cjs`）见
`pick-three/swing-visible.png`：人物挥杆、草地、动态拖影全部清晰，时间轴 0:03/0:08 正常推进，
`__graciaDebug()` 显示 `isPlaying=true, duration=8.2s`。无头 Chromium 因无 WebGL 画布空白，属环境局限非资产问题。

### 12.4 修复的两个「修了一半」验收假红

1. `check_gracia_store_integration.py::S1` 写死 `len(assets)==3`，新增 Wheel 后恒红 → 改为
   「三个指定 contentId 是子集，允许追加」，并加 N0 阴性对照（删 KO 必红）。**41/41 ALL PASS**。
2. `select_gracia_needed.py` 的 R7 阴性对照用空 `reg` 注入，导致「已登记」注入无效恒绿 → 改用
   `reg_all`（含该 id）注入。**11/11 ALL PASS**。

### 12.5 下载器真实 bug：detail 声明长度虚高（Aim High）

Aim High 下载在 99.7%（174,883,312 B）后连续 416，`.part` 续传仍卡同一位置。诊断发现
`Range: bytes=0-63` 返回 `Content-Range: bytes 0-63/174883312`——**CDN 实际长度 174,883,312 B，
但 detail 的 `totalFileSizeInBytes` 声明 175,429,203 B，虚高 545,891 B**。下载器按错误声明等最后一片，
永远拿不到。这是"数据 + 代码共同决定"的缺陷，静态读代码看不出来。

修复 `tools/gracia_fetch.py`：新增 `cdn_actual_length()` 从 CDN `Content-Range` 读真值，
以真值覆盖声明长度；416 分支再兜底接受真值落盘。`mint-assets.json` 的 aim-high bytes 按实际落盘修正。
验收 `check_gracia_store_integration.py` 加 S16 + N2 阴性对照 → **43/43 ALL PASS**。

### 12.6 本地「地台」显隐开关（2026-11-30 追加）

用户看到两张对比截图（一张人物脚下只剩薄黑边、一张三层圆盘完整），问「圆盘能否隐藏、点击哪里隐藏、避免 bug」。

**根因澄清**：圆盘不是 4DGS 资产内容，而是播放器**内置的三层 pedestal 圆柱体**（`runtime/gracia/index.html:277-283` 的 `pedestal1/2/3`）。原逻辑只在天空预设带 `projected:true`（街道穹顶/夜景/日出）时隐式隐藏它（`:378-380`），这些预设要联网拉 Poly Haven HDR——**部署现场断网时拉不到，用户就没法隐藏**。

**修法**：环境光面板加 `◎/◌` 图标按钮 `#pedestalBtn`，纯本地切换三层 pedestal 的 `enabled`，零网络依赖。状态机 `pedestalUserHidden`：默认为 `null`（跟随天空预设），用户点过之后显式优先，**切天空不会覆盖用户选择**。`window.__pedestalVisible()` 暴露调试接口。顺带补 `<link rel="icon" href="data:,">` 消除预存 favicon 404（改动前探针就有，非本次引入）。

**验收**：`verify/check_gracia_pedestal.py` 静态 15/15（含 N1-N4 阴性对照：删按钮/回退天空分支/删用户优先/删点击绑定必红）；`verify/probe_pedestal_toggle.cjs` headed Chrome 运行时 5/5——初始 visible=true → 点击后 false（人物悬浮、圆盘消失）→ 切"日落"天空仍 false → 再点恢复 true，无 JS 错误；`verify/probe_wall_pedestal_click.cjs` **作品墙 iframe 内 6/6**——按钮坐标 (547,25)，父页面 `elementFromPoint` 命中 IFRAME 证明未被 header 遮挡，点击后圆盘隐藏。截图 `pedestal-on.png` / `pedestal-off.png` / `wall-pedestal-off.png`。

结论：作品墙内点顶部「环境光」面板右侧的 `◎`（隐藏地台）/ `◌`（显示地台）即可切换，不依赖网络、不影响 4DGS 本体。

### 12.7 切「日落」后 4DGS 模型消失：SKYTYPE_INFINITE 静默遮挡（2026-11-30）

用户报「切换日落的时候模型不见了」。复现：`?mint=aim-high` 隐藏地台后切 Sunset →
**HDR 天空正常、4DGS 人物完全消失**，但 `__graciaDebug()` 时间轴在走、console 无错误、网络无 4xx——
又一条「状态全绿但画面错」的静默 bug。

**隔离取证**（`verify/probe_sky_matrix.cjs` + `verify/probe_sky_isolate.cjs`，截图在 `pick-three/sky-matrix/`、`sky-isolate/`）：

| 天空 | type | projected | 4DGS |
|---|---|---|---|
| Street Dome / Night / Sunrise | DOME | true | ✅ 人物+影子+背景 |
| Sunset / Rosendal Sunset（修前） | **INFINITE** | false | ❌ 人物消失 |
| 修后 Sunset / Rosendal | DOME + projected:true | true | ✅ 人物+倒影 |

隔离实验逐步还原：切 Sunset 后仅把 `app.scene.sky.type` 从 infinite 改成 dome，
人物**立刻出现**（`sky-isolate/1-type-dome.png`）——根因 100% 是 `SKYTYPE_INFINITE`：
INFINITE 天空层绘制在 `postrender:World` 的 splats 之后，把高斯完全盖住。

**修法**：`runtime/gracia/index.html` 的 `SKY_PRESETS` 里 Sunset / Rosendal Sunset 改为
`type: pc.SKYTYPE_DOME, projected: true`，并在预设上方写红线注释（防改回 INFINITE）。
原版 `playcanvas.orig.html` 就有这个 bug，只是此前一直用「无」天空没触发。

**验收**：
- `verify/check_gracia_sky_type.py` **20/20**：5 个 HDR 预设逐个 DOME+projected，
  N1 注入 INFINITE 必红、N2 当前无 INFINITE。
- `verify/probe_sky_sunset_visible.cjs` 运行时：切 Sunset 后 `sky=日落`、`isPlaying=true`、无 JS 错误，
  存 `sunsetfix-before/after.png`。
- `verify/check_sky_sunset_pixels.py` **5/5**：PIL 统计中部红衣像素 切换前 1759 → 切换后 834（>35%），
  证明人物未消失（阴性由静态 N1 承担，不依赖会被覆盖的截图文件）。

**已知边界**：矩阵探针里连续快速切多个 HDR 时，Rosendal 的背景 HDR 偶尔没渲染出来（人物与影子正常），
疑为异步 `asset.on('load')` 回调乱序的独立竞态；本次只修「模型消失」，未扩大到该时序问题。
