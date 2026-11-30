# verify/fixtures —— 只读真值夹具

| 文件 | 用途 | 生成来源 |
|---|---|---|
| `4dv-decode-truth.json` | 4DV `.c.ply` 位布局/时间通道的原厂 WASM 真值 | `probe-4dv-truth.cjs` |
| `4dv-sh-truth-wedding.json` | 婚礼 HQ 的 SH 逐点真值（R²=1.0 校准） | `probe-4dv-sh-truth.cjs` |
| `gracia_chunk_urls.json` | Gracia 分块协议取证样本 | `probe_gracia_chunks.py` |

规矩：夹具**只读**，脚本不得就地改写；更新必须附来源命令与哈希变化说明。
