# 上游跟踪与改动记录（UPSTREAM）

本目录的 99% 代码来自 **Visionary**（Apache-2.0）。本文件是「我们改了哪些」的唯一权威记录 —— 升级上游前先读这里。

---

## 1. 上游锚点

| 项 | 值 |
|---|---|
| 仓库 | https://github.com/Visionary-Laboratory/visionary |
| 许可证 | Apache-2.0 |
| 当前锚定 commit | `76a2b93`（2026-10-15，*update project url*） |
| 本地参考克隆 | `vendors/Visionary/`（只读，不参与构建） |
| 导入方式 | 拷贝 `vendors/Visionary/src` → `4dgs-viewer/src`，**不做 npm 依赖** |

导入方式选择「源码拷贝」而非「包依赖」的原因：上游未发布 npm 包，且我们需要改内部管线（时间维度），Fork 式维护更直接。

---

## 2. 改动清单

> 判定方法：`diff -rq 4dgs-viewer/src vendors/Visionary/src`
> **没有出现在本表里的差异，都是尚未记录的改动 —— 升级前必须先补录。**

| # | 文件 | 类型 | 内容 | 引入版本 |
|---|---|---|---|---|
| 1 | `src/web4d-boot.ts` | **新增** | 项目启动层：资产注册表、相机预设、自动环绕、坐标校正 `FIX_TABLE`、嵌入态（`?embed=1`）宿主桥接、原生 4D 挂载（`attachNative4D`） | v0.8.0 / v0.9.0 |
| 2 | `src/shaders/preprocess.wgsl` | **修改** | 新增 `Time4D` struct + `gaussian_motion` storage（group1/binding5）+ `uTime4D` uniform（group3/binding2）+ `read_motion_kinematics()` / `eval_time4d()`；主 kernel 在 `read_gaussian_pos_opacity` 之后应用 `pos(t)` 与门控 `w(t)` | v0.9.0 |
| 3 | `src/preprocess/gaussian_preprocessor.ts` | **修改** | 新增 `time4dUniforms`(16B) / `dummyMotionBuffer`；两个 bind group layout 各加一项；`dispatchModel` 增 `time4d` 入参 + `packTime4D()` + `resolveMotionBuffer()` | v0.9.0 |
| 4 | `src/point_cloud/point_cloud.ts` | **修改** | 新增 `motionBufferGPU` 字段与 `has4D / getMotionBuffer / setMotionBuffer / setTime4D / getTime4D` | v0.9.0 |
| 5 | `src/renderer/gaussian_renderer.ts` | **修改** | `prepareMulti` 把 `pc.getTime4D()` 透传给 `dispatchModel` | v0.9.0 |

改动特征：全部是**附加式**（新增字段/新增 binding/新增分支），未改写上游既有逻辑，静态资产走原路径完全不受影响。这是为降低上游升级冲突面刻意设计的，见 §4。

### 2.0 已发现但**故意未修**的上游问题

`shaders/preprocess.wgsl` 末段 `if (global_index % keys_per_wg) == 0u {` 少了外层括号。
在 WGSL 里 `(a % b) == 0u` 本身是合法的关系表达式，**Tint 能正确解析**，所以运行无碍；
但 `wgsl_reflect` 这类按 C 风格处理 `if (` 的解析器会误报语法错误。
离线校验脚本需先做等价改写（见 `verify/check-wgsl` 用法）。**不改上游**，避免制造无谓的 diff。

### 2.1 为什么坐标校正要改 `rotation` 而不是 `transform`

`GaussianModel.ts:179-188` 对模型恒乘 `diag(1,-1,-1)`（OpenCV 系修正），我们的资产是 Y-up，会被多转 180°。
渲染器**每帧**调 `syncTransformToGPU()` 用 TRS 重算并覆盖 `transform`，因此只能改 `rotation`（`D × RotX(π) = I`）。
详见 `docs/4DGS渲染源接线与宿主桥接-v2.1.md §11`。

---

## 3. 上游升级流程

```bash
# 1) 拉新版参照
cd vendors/Visionary && git fetch origin && git log --oneline -10 origin/main

# 2) 看上游改了什么
git diff 76a2b93..origin/main --stat

# 3) 用脚本对比我们的拷贝，找出「我们的改动」与「上游的改动」是否冲突
cd ../.. && bash scripts/diff-upstream.sh

# 4) 按 §2 清单逐条重放我们的改动（改动少，重放比重型 rebase 可靠）

# 5) 更新 §1 的锚点 commit，并在 §2 补一行日期
```

### 自动检查上游是否有新版

```bash
cd 4dgs-viewer && node scripts/check-upstream.mjs
```

输出示例：
```
上游最新 commit: a1b2c3d (2026-12-01)  Merge pull request #42
当前锚点      : 76a2b93 (2026-10-15)
状态          : ⚠ 落后 7 个 commit
```

---

## 4. 改动代价评估（升级时参考）

| 改动面 | 波及文件数 | 风险 |
|---|---|---|
| `web4d-boot.ts` | 1（新增文件，零冲突） | 低 —— 上游不会碰这个文件名 |
| GPU compute 时间求值 | 3–5（`preprocess.wgsl`、`point_cloud.ts`、bind group、uniform） | **中** —— 这是核心管线，上游若重构投影阶段会冲突 |

策略：时间求值改造采用 **「独立 motion buffer + 新 binding」** 的附加式设计（见 `docs/4DGS渲染器技术路线与标准方案-v1.0.md §5.3 方案 B`），静态资产走原路径完全不受影响。这样上游升级时，冲突面被限制在「新增代码」而非「改写的旧代码」。

---

## 5. 不得引入的代码

| 仓库 | 许可证 | 原因 |
|---|---|---|
| FreeTimeGS | AGPL-3.0 | 强传染，拷贝即要求全产品 AGPL |
| 4DGT | CC BY-NC 4.0 | 禁商用 |

这两者只允许**阅读语义定义**，禁止把实现拷贝进 `4dgs-viewer/src` 或 `frontend/src`。
提交前自检：`grep -rn "freetime\|FreeTimeGsVanilla\|4DGT" 4dgs-viewer/src frontend/src` 必须为空。
