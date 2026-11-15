# vendors/ 开源 4D 高斯参考库 · 下载来源台账（SOURCES）

> 用途：为 web4D（路线 B：4DGS 训练增强 / 真 6DoF）集中存放**官方开源仓库源码**，只作学习、对照、本地改写基线。
> 规则：本目录**只读参考**；不删除已有仓库；不凭记忆填 URL——每条都以 `git remote -v` + GitHub API 实测为准。
> 核验时间：2026-11-09（API `repos/...` 与 `git remote -v` 双证）。

---

## 一、已入库（可直接研究）

| 目录 | 官方仓库 | 是什么（实测） | 规模 | 许可 | 克隆命令 |
|------|----------|----------------|------|------|----------|
| `4DGT/` | https://github.com/facebookresearch/4DGT | NeurIPS 2025 Spotlight《4DGT: Learning a 4D Gaussian Transformer Using Real-World Monocular Videos》；Meta Reality Labs + 浙大；**前馈式**：加载预训练权重直接出高斯，不做逐场景优化 | 498★ / 仓库 78MB | **CC BY-NC 4.0（禁商用）** | 见下方模板 |
| `4DGaussians/` | https://github.com/hustvl/4DGaussians | CVPR 2024，4DGS 事实基准（HUST + 华为）；**逐场景优化**（小时级），改自 3DGS | 4019★ / 仓库 66MB | **Apache-2.0** | 同上 |
| `Instant4D/` | https://github.com/Zhanpeng1202/Instant4D | NeurIPS 2025《Instant4D: 4D Gaussian Splatting in Minutes》；**单目视频** + 分钟级优化；输入普通单目视频，本机无 GPU 不可跑 | 198★ / 仓库 432MB（其中 `example/` 452MB 示例数据） | 仓库未声明 LICENSE（默认全版权保留，仅学习） | 稀疏克隆，见下 |
| `FreeTimeGS/` | https://github.com/OpsiClear-4DGS/FreeTimeGsVanilla | web4D 路线 B 指定训练引擎（CODEBUDDY.md §二）；gsplat 上的 FreeTimeGS 最小实现，多视角视频输入，含训练/导出/viewer | 196★ / 仓库 105MB | **AGPL-3.0**（传染性，商用需评估） | 同上 |

渲染端（对应 CODEBUDDY.md §四「WebGPU（Visionary、Spark）」）：

| 目录 | 官方仓库 | 是什么（实测） | 规模 | 许可 |
|------|----------|----------------|------|------|
| `Visionary/` | https://github.com/Visionary-Laboratory/visionary | WebGPU 高斯泼溅平台（含 `index_visions/`、demo、帮助页与中文 README），纯前端渲染 | 534★ / 67MB | 见仓库 LICENSE |
| `Spark/` | https://github.com/sparkjsdev/spark | Three.js 生态的 3DGS/动态高斯 Web 渲染库（`dist/`+`examples/`），即流传清单里 `forge-gfx/forge` 301 后的真实目标 | 3887★ / 103MB | **MIT** |

> `Instant4D/` 的 `example/` 占 452MB（示例数据，非源码），已用稀疏检出排除；需要示例数据时单独下载：
>
> ```bash
> cd Instant4D && git sparse-checkout set --no-cone '/*'
> ```

克隆模板（本机 git 在沙箱下必须限内存，否则 `invalid index-pack output`）：

```bash
cd D:/HBuilderProjects/web4D/vendors
GIT_PACK_THREADS=1 git -c pack.windowMemory=50m -c pack.packSizeLimit=50m \
  -c core.compression=0 -c core.packedGitLimit=128m clone --depth 1 <URL> <目录名>
```

---

## 二、4DGT 实情（与网上流传说法不符的部分，按 README/代码为准）

| 网上说法 | 仓库实情 |
|---|---|
| "输入多视角视频" | 输入是 **Project Aria 眼镜的单目第一人称视频**（`.vrs`，经 `tlod/scripts/run_vrs_preprocessing.sh` 转成 `camera-rgb-rectified-600-h1000` 帧序列），**不是**多视角相机阵列 |
| "几秒 / 10 秒重建" | 前馈推理确实免逐场景训练，但 README 明确：128 帧整段渲染"需要一些时间"，显存 **≥16GB**；速度随 GPU 与帧数变化，没有官方 10s 指标 |
| "长视频拖拽跳转 <5ms、零延迟" | 官方只提供本地简易 viewer（`python -m tlod.run_viewer`，空间/时间滑条），并写明**异步预测会拖慢交互**；无任何 5ms 时延指标 |
| "工业级数字孪生落地、PSNR 高 2.3dB" | README 无此数据；许可为 **CC BY-NC 4.0（禁止商用）**，不能直接用于对外商业交付 |
| "社区 30+ 衍生项目、工业插件" | 未在仓库中出现；实际 12 fork |

对 web4D 的用法：只作**重建端参考**（前馈出高斯的思路、LOD 分层高斯设计 `tlod/`）。它自带的是 Python 侧渲染/viewer，**不能替换**本项目前端 WebGPU 播放器；产物要进播放器仍需转成 `.4dv`/`.4dgs` 一类的可流式格式。

---

## 三、传抄清单里查不到的地址（2026-11-09 实测）

| 流传条目 | 实测结果 | 处理 |
|---|---|---|
| `ScuCV/Instant4D`（"四川大学 & CMU"） | **404，仓库不存在** | 真实仓库是 `Zhanpeng1202/Instant4D`（198★），已按真实地址入库 |
| `forge-gfx/forge`（"World Labs / 李飞飞 4D 引擎"） | **301 → `sparkjsdev/spark`**（Three.js 的高斯泼溅渲染库，3887★，MIT），与 World Labs 无关 | 已按真实地址入库为 `Spark/` |
| `liaozhanfeng/SharpTimeGS`（"CVPR 2026 工业级"） | 仓库存在但 **README 只有一行标题、无代码无文档，3★** | 未入库（空壳，无可研究内容） |
| `splat-walk`（"2026-11 更新的 4D 漫游查看器"） | **不存在**；`github.com/topics/4dgs` 是话题聚合页，不是仓库 | 未入库 |
| `Visionary-Laboratory/visionary`（"Web4DGS Viewer，WebGPU 纯前端"） | 仓库真实存在：**Visionary — WebGPU 高斯泼溅平台**，534★；但并非"4D 时间轴查看器" | 已入库为 `Visionary/`（渲染端参考） |
| `xiaobiaodu/Mobile-4DGS`（"移动端 4MB 模型"） | 仓库真实存在，18★，有项目页与 arXiv，属移动端静态+动态 GS | 暂未入库（本机无移动端落地需求） |

---

## 四、目录约定

```text
vendors/
├── SOURCES.md      # 本台账（唯一真源）
├── 4DGT/           # facebookresearch/4DGT（Meta，前馈式，CC BY-NC）
├── 4DGaussians/    # hustvl/4DGaussians（CVPR'24 基准，Apache-2.0）
├── Instant4D/      # Zhanpeng1202/Instant4D（NeurIPS'25 分钟级，稀疏检出）
├── FreeTimeGS/     # OpsiClear-4DGS/FreeTimeGsVanilla（路线 B 训练引擎，AGPL-3.0）
├── Visionary/      # Visionary-Laboratory/visionary（WebGPU 渲染候选）
└── Spark/          # sparkjsdev/spark（Three.js 动态高斯渲染，MIT）
```

新增库时：1) 先 GitHub API 验真（`repos/<owner>/<name>` 返回 200）；2) 用上方模板克隆；3) 在本台账加一行并写明许可；4) 不动其它目录。
