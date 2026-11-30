# Gracia 4DGS 本地镜像（:3003）

把 Gracia 官方 PlayCanvas demo 的 SDK 与 **Fashion 红裙人物 `.mint` 体积视频**完整镜像到本机，运行时**外部请求数 = 0**。

## 启动

```bash
cd gracia-local
node serve.cjs
```

打开 http://127.0.0.1:3003/ ，点击画面任意处开始播放（浏览器要求用户手势后才允许音频/视频时钟）。

- 拖拽：旋转视角
- 底部时间轴：播放 / 暂停 / seek（25 秒）
- `SCENE`：切换内容（当前只镜像 Fashion）
- `ENVIRONMENT`：切换 HDRI 重光照（本地默认 `None`，线上预设需联网）
- `Open file…`：可直接加载本地 `.mint` / `.sog` 文件（官方 SDK 原生能力）

浏览器要求 Chrome / Edge 113+ 且 WebGPU 可用。

## 目录

```
serve.cjs                      本地静态服务 + 复刻 /header /chunks 流协议
index.html                     官方页面本地化版（由 tools/build_page.py 生成）
playcanvas.orig.html           官方原始 HTML（对照用）
dist/GraciaAIO.js              @gracia/web-sdk/aio（2.75 MB）
dist/GraciaWebCore.js          Emscripten 胶水（995 KB，wasm 内嵌 base64）
pc/                            PlayCanvas 2.17 ESM（3 个文件）
demos.json                     本地 demo 清单（仅 Fashion）
demos.all.json                 官方 5 项完整清单（备份）
stream/<id>/metadata.json      内容元数据（音频链接已改本地）
stream/<id>/header.json        mint 头（base64，25,928 B）
stream/<id>/chunks/0~15.bin    16 个分片，共约 180 MB
stream/<id>/audio.wav          8.7 MB 音频
tools/fetch_stream.py          幂等下载脚本
tools/build_page.py            生成 index.html
```

## 流协议（本地复刻）

| 端点 | 返回 |
|---|---|
| `/api/market/api/v1/demo` | demo 清单（streamingId + label） |
| `/api/v1/streaming/content/{id}` | metadata（name / initialSpawn / renderer=rigel v4 / fileType=mint v6） |
| `/api/v1/streaming/content/{id}/header` | `{"header": "<base64 25928B>"}` |
| `/api/v1/streaming/content/{id}/chunks?indexes=0,1` | 本地分片 URL 数组（只返回真实存在的分片） |
| `/stream/{id}/chunks/{i}.bin` | 分片二进制（约 11 MB） |

官方线上链路为 `market.gracia.ai` 签发 → `streaming-storage.gracia.ai` 下载，请求头 `X-VIEW-TOKEN`（官方页面公开 demo JWT）。本地服务把它替换成同域路径，**未改 SDK 一行代码**。

## 复验

```bash
node verify/probe-gracia-offline.cjs
```

判据：`EXTERNAL (0)`、`FAIL / 404 (0)`、16 个 chunk 全部 200、时间推进到 `0:20 / 0:25`、拖拽后人物从正面变侧面。

## 合规

`.mint` 资产与 SDK 版权归 Gracia，**仅本机技术验证**，不得商用、再分发或提交公开仓库。`.gitignore` 已排除第三方资产与二进制。技术细节见 `docs/真实4DGS资产本地化-4DV与Gracia-v1.0.md`。
