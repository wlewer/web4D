# 4DV 高清档升级记录（v1.0 · 2026-11-16）

> 起因：用户看作品墙截图指出「下载的完全没有达到 4D 高清画质效果，拷贝的是残次品」。
> 批评成立：此前下载的都是**标清档**，而且自研 ONNX 正是由标清源转的——画质上限被锁死。

---

## 0. 问题实证（不是猜）

| 案例 | 此前本地档位 | 官方高清档 | 差距 |
|---|---|---|---|
| wedding | 100w+sh0_v2（66 MB） | 200w+sh2_v2（82.7 MB × 2） | 点数一半、SH 少 2 阶 |
| **rocket** | **40w+sh0（96 MB）** | 80w+sh3（16.2 MB × 7） | **最低档** |
| cat | 100w+sh0_v2（333 MB） | 200w+sh2_v2（100.7 MB × 10） | 点数一半 |
| timtalk | 100w+sh0（290 MB） | 200w+sh2（108 MB × 10） | 点数一半 |

---

## 1. 高清档已全部下载

```bash
.venv/Scripts/python.exe tools/fetch_demo_cases.py \
  --cases wedding rocket cat timtalk --quality hq --workers 4
# 完成：新增 29 · 已有 12 · 失败 0 · 新下载 2440.6 MiB
```

下载器复用既有 Range 4MiB 分片 + `.part` 断点续传 + 长度校验（`runtime/4dv/tools/fetch_demo_cases.py`），2.44 GB 一次成功。

---

## 2. 解码器坑：`AssertionError: PLY 字节数不匹配`

**首次试解 3 个高清档全红**，我先前"sh2/sh3 与解码无关"的判断是错的。取证：

| 档位 | vertex 段 | 附加段 | 每点字节 |
|---|---|---|---|
| sh0 标清 | 6×u32 | 无 | 24 B |
| rocket sh3 | 6×u32 | 无 | 24 B（4DV 的 sh3 仍用 6 u32） |
| **wedding/cat/timetalk sh2** | 6×u32 | **`element sh <N>`：24×uchar** | **48 B** |

根因：高清档在 vertex 段之后有**独立的 `element sh` 段**（高阶球谐 24 字节/点）。旧 `read_ply()` 把文件当纯 `6×u32/点`，长度校验必然失败。

**修复**（`verify/decode_4dv_ply.py::read_ply`）：
1. 从 header 动态数 vertex 段的 property 数算 stride（不写死 6）；
2. 按"段"解析 vertex 之后的所有 element，累计 `count × bytes_per_property` 为 `tail_bytes`；
3. 校验改为 `chunk_offset + nv*stride*4 + tail_bytes == file_size`；
4. 高阶 SH 段**不解码**（4DV 的 `readColor()` 只取 DC，与本项目 ONNX 契约的 SH0 语义一致）——这点已由原厂 WGSL 取证（`verify/4dv-wgsl-extract.txt:350-362`）。

修复后 4 个高清档全部解码成功：

| 案例 | 高清点数 | 标清点数 | motion 非零 |
|---|---:|---:|---:|
| wedding | **1,789,808** | 1,262,934 | 84.1% |
| cat | **2,180,933** | 1,308,078 | 79.8% |
| timtalk | **2,340,420** | 1,333,228 | — |
| rocket | 694,813 | 3,429,566（7 段聚合） | 54.4% |

---

## 3. ONNX 重转（画质上限真提升）

备份旧 ONNX 到 `verify/backups_onnx_hq/`（339 MB + 170 MB），再用高清源重转：

| 资产 | 旧 | 新 | 说明 |
|---|---|---|---|
| `real4dgs-wedding-hq.onnx` | 40 万点 / 170 MB | **80 万点 / 339 MB** | 采样翻倍（源 178 万点），去降级参数不变 |
| `real4dgs-rocket-hq.onnx` | 80 万点 / 339 MB | 42.6 万点 / 180 MB | **点数反而少**：高清源 69 万点（7 段 sh3 各不同），但源精度更高；`--zero-motion` 与取景参数不变 |

> 火箭点数下降是诚实结果，不假装提升。离线投影 `verify/out/hq-rocket-preview.png` 验证：塔架完整、竖直、居中、无飞散。

---

## 4. 作品墙海报（空白卡问题解决）

红框里的空白卡是"4DGS 无海报"，不是资产缺失。修复方式：

- **不用离线点图**（试过 `render_onnx_preview.py` 出图，模糊难看，当海报会更像残次品，已删除）；
- 改用 **4DV 官方真实渲染海报**（cat/wedding/rocket/timtalk 四张，1920px / 1080px），走 `/dv/4dgs/demo/...` 同源路径；
- 自研 ONNX 的 7 个案例仍用文字占位，明写"无实拍海报·数据已本地化"，**不拿 4DV 海报冒充自研渲染结果**。

踩坑：子 Vite 的 public 服务对启动后新增文件不可见（新增 `/models/posters4d/*.jpg` 返回 404），且用户取消过服务任务不能重启 → 改用 `/dv` 挂载（single-entry 自写静态服务，实时读磁盘，4 张海报全部 200 + 正确 MIME）。

---

## 5. 验收

- `verify/check_4dv_new_cases.py` 5/5
- `verify/check_gracia_all_demos.py` 5/5
- `verify/check_assets_lab.py` 15/15
- `verify/probe_assets_lab.cjs` **23/23**（V23 真跑 DOM：26 卡片 / 11 个 4DGS / 19 张海报全加载 / rail 切换 / 返回墙）
- embed 56/56 · single_entry 11/11 · orbit 19/19 · 双侧 tsc 0
- 离线投影取景验证：`verify/out/hq-rocket-preview.png`

**诚实边界**：高清档是 4DV 官方公开 demo，版权归 4DV.ai，**仅本机技术研究，不商用不再分发**。真实 splat 画质仍需桌面 Chrome + WebGPU 终验（无头环境只能证伪取景/完整性/飞散）。
