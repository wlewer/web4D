# verify —— 门禁与取证脚本

> 约定：**根目录只放脚本/配置；一切运行产物（png/jpg/npz/bak/log）写进 `verify/out/`**（已 gitignore）。

## 一键门禁

```bash
bash verify/run_quality_gates.sh
```

包含：engine `tsc -b` → 时间轴单测 25 断言 → 72 段资产契约 → Python 语法 → 资产目录一致性(+API)
→ GPU 生命周期/失败退避 → 清单回退 → 宿主 UI（8/8）。

## 必跑专项

| 脚本 | 锁什么 |
|---|---|
| `check_single_entry.py` | 单入口/端口/代理/模型根兼容（11/11，含阴性对照） |
| `check_asset_catalog.py --api http://127.0.0.1:5180` | 4DV/Visionary/GLB/Gracia/mint 目录与 URL 一致 |
| `check_assets_lab.py` / `probe_assets_lab.cjs` | 资产实验室静态/运行时（18/18、24/24） |
| `check_host_ui.cjs` | 菜单 7 条扁平、/lab 内嵌、旧路由回落（8/8） |
| `check_asset_posters.py` | 海报 15/15 可见 + :5180 响应 MD5（6/6） |
| `check_gracia_*.py` | Gracia 本地流/mint 商店（取证 17/17、接入 43/43、墙 34/34） |
| `check_sequence_runtime.cjs` / `check_sequence_fallback.cjs` | 分段流式 GPU 生命周期与回退 |

## 脚本分层（按文件名前缀）

- `check_*`：契约/门禁，带阴性对照，改动相关代码后必须跑；
- `probe_*`：一次性运行时取证（Playwright 截图/网络），产物进 `verify/out/`；
- `diag-*`：故障诊断，常故意访问已关闭旧端口（3002 等），**不属于门禁**；
- `build_*` / `make_*` / `decode_*` / `clip_*`：资产构建链，输入输出都在 `models/`、`verify/out/`。

## 产物目录

`verify/out/`：门禁报告、截图、下载缓存、旧版大文件（local-cache/、legacy-shots/）。可随时清空，不影响源码。
