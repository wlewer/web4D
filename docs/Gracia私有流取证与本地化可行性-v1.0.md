# Gracia 私有流取证与本地化可行性 v1.0（2026-11-29）

## 1. 结论（先回答用户三问）

1. **是不是 iframe 官方平台？** 是。作品墙 Gracia 组直接嵌入本地镜像的原厂 viewer
   （`/gracia/?stream=<streamingId>`，PlayCanvas + 原厂 WASM 渲染核心），未经过自研引擎。
2. **这些流是不是真 4DGS？** **是高斯**，但不是本项目使用的 FreeTimeGS/.c.ply/.onnx 容器：
   - 容器：`mint v6`，分块 `SANT`；
   - 渲染核心：`GraciaWebCore.js` 内嵌 **WASM**，导出符号含 `SplatsData / SplatsVS / SplatsFS /
     GPUSort / StaticPreprocess / VideoPreprocess / RQPerFrameRotations / StaticPerSplat`；
   - 即：逐 splat 属性 + 每帧旋转/视频预处理 → **时间维由 GPU 解压/预处理** 的 4D 高斯流。
3. **能否抓下来用自研引擎渲染？** **当前不能直接落地**，原因是**编解码层私有**，不是缺文件：
   - 本地已完整下载 5 个流（`runtime/gracia/stream/`，2.5GB，含 chunks）；
   - chunk 内没有 `ply/gzip/zstd/lz4/SPZ/SOG/ksplat` 等标准签名（逐字节扫描）；
   - WASM 无 CPU 解码导出（仅 `_main/_malloc/emwgpu*`），属性只在 **GPU 缓冲**里以
     **u16 量化 + 分页/环形缓冲** 存在，量化解压依赖原厂 per-chunk 表（在 WASM/私有头内）。

## 2. 已完成的取证（可复现）

- 抓取工具：`verify/gracia_gpu_capture.cjs <streamingId> [waitMs]`
  - 注入 `createBuffer`，给 STORAGE 缓冲补 `COPY_SRC`；
  - 分 1MB 窗口 `copyBufferToBuffer → mapAsync → 落盘`（避免大字符串超时）；
  - 产物：`verify/out/gracia-capture/<id8>/buf-*.bin`（本次 58MB，Singer）。
- 布局探针：`verify/gracia_layout_probe.py`
  - 32MB×4 属性缓冲：u16 量化（低 16 位有效，高 16 位为 0）；
  - 2MB 缓冲：4×f16 旋转候选（约 24% 范数 ∈[0.7,1.3]）；
  - 256MB/128MB 缓冲：分页/环形，仅首窗有数据；mid/end 全 0（流式驻留，不是全量属性）。
- 容器头：`header.json` 为 13KB base64（u32 头部 + 浮点表）；chunk 头 `SANT` 后为
  段长/计数（如 `0x00a99491=11,113,617` 恰为该 chunk 字节量级），无标准容器。

## 3. 本地化路线与代价（供拍板）

| 路线 | 做法 | 代价/风险 | 产出 |
|---|---|---|---|
| A. 逆向 SANT/量化表 | 从 WASM/私有头还原 per-chunk min/max 与字段序；CPU 解出 pos/scale/rot/opac/SH → 转 `.4dgs`/ONNX | **高**：无符号、无源码，WASM 内 shader/量化常量需逐段验证；周期以“人周”计 | 真正本地引擎渲染 |
| B. 厂商导出 | 向 Gracia 申请 `.ply/.ply 压缩/SPZ` 等标准导出 | 商务依赖，可能不给 | 立即可用 |
| C. GPU 回读“导出快照” | 用本工具读回某时刻驻留属性，按试错法重建一帧点云 | 中：需逆出量化；仅静态/单帧，4D 时间维缺失 | 可做“本地预览”demo |
| D. 保持 iframe | 现状（已明确标注“原厂私有流·非高斯容器”） | 无 | 仅展示，不体现自研价值 |

**建议**：优先 B；若必须自研，按 A 立项（先把一个 chunk 的量化表与字段序还原，再扩到全流）。
C 只适合做技术演示，不建议作为产品路径。

## 4. 当前处置

- 按要求**未改动**作品墙嵌套与 Gracia 卡；
- 保留抓取/探针工具与 58MB 取证样本，供后续 A/C 路线直接复用；
- 自研引擎与 4DV/Visionary 资产的渲染链路不受影响。
