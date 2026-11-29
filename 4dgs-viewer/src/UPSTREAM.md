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
| 6 | `src/io/4dgs_container.ts` | **新增** | `.4dgs` 自有容器（含品牌指纹 BRND）读写；上游无此概念 | v0.9.14 |
| 7 | `src/io/index.ts` | **附加** | `ThreeJSModelData` 接口加可选 `animations?()`（可选成员，OBJ/FBX/STL/PLY 适配器零改动） | v0.9.19 |
| 8 | `src/io/threejs_adapters.ts` | **附加** | GLTF clips 透传：`animations()` + `_lastAnimations/getLastAnimations` + load 回调内挂 `scene.userData.gltfAnimations`（修复「只 resolve(gltf.scene) 丢 animations」历史缺陷；不改任何上游签名） | v0.9.19 |
| 9 | `src/app/app.ts` | **改写** | `load3DModel` 从上游 TODO 抛错改为诚实降级：GLB/glTF 明确提示走 `/assets-lab.html`，不假装加载成功（该方法上游本就未实现，改写的是预留分支） | v0.9.19 |
| 10 | `src/assets-lab/` | **新增目录** | 本地合规资产实验室（Three.js WebGLRenderer 独立 Vite 入口 `assets-lab.html`），零入侵主渲染路径 | v0.9.19 |
| 11 | `src/embed/` | **新增目录** | 插件化嵌入协议：protocol/host-sdk/bridge/web4d-element，零依赖单文件 ESM SDK（`npm run build:sdk`） | v0.9.22 |
| 12 | `src/UPSTREAM.md` | **新增** | 本台账自身（diff 会对出它，记录于此以免护栏误报） | v0.9.0 |
| 13 | `src/io/four_dgs_loader.ts` | **新增** | `.4dgs` 容器加载器：容器 → 引擎 gaussianBuffer/shCoefsBuffer 契约 + `toMotionBin()` 原生 4D 运动学直挂（`lastNative4D`）；布局对齐 splat_loader（f16 N×10 + u32 N×24），COV6 免 buildCov、SH0C 位模式直拷 | v0.9.28 |
| 14 | `src/io/universal_gaussian_loader.ts` | **附加** | 注册 `.4dgs` 分发（Map 加 `['4dgs', new FourDgsLoader()]` + detectLoader 分支） | v0.9.28 |
| 15 | `src/io/index.ts` | **附加** | `GaussianFormat.FOUR_DGS` 枚举 + `detectGaussianFormat('.4dgs')` + `getSupportedGaussianFormats()` 追加（原 #7 之外的第二处附加） | v0.9.28 |
| 16 | `index.html` | **附加** | fileInput accept 补 `.4dgs` | v0.9.28 |
| 17 | `src/models/model-entry.ts` | **附加** | `ModelType` 联合类型补 `'4dgs'`（file-loader 的 addModel 映射需要） | v0.9.28 |
| 18 | `src/app/managers/camera-manager.ts` | **修改** | `useFov` 45→50，对齐原厂 4DV `settings.json` 的 `camera.fov=50`；解决自研引擎取景比官方更"窄/近"的观感差（2026-11-18 取证，官方截图 vs 引擎截图同机位对比） | v0.9.37 |
| 19 | `src/point_cloud/dynamic_point_cloud.ts` | **附加** | 计算 `shDegree` 后写 `globalThis.__web4dShDeg/__web4dShChannels`，供 HUD 以**实际张量通道数**实时自证球谐阶数（不是写死标签） | v0.9.37 |

> **护栏**：`bash scripts/diff-upstream.sh`（2026-11-16 补齐落地，此前 §3 引用了不存在的脚本）逐条差异核对本表，「已改未录」exit 1。改上游源码前先跑一次确认基线全绿，改完把新差异补录进本表再收工。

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

## 5. 分层纪律（模块化 · 与上游长期共存的前提）

自研与上游共存的三条硬规则——违反任何一条都会让未来上游升级的重放成本失控：

1. **新增能力一律新增文件/目录**（如 `web4d-boot.ts`、`assets-lab/`、`embed/`、`io/4dgs_container.ts`），绝不把自研逻辑散进上游既有文件。上游不会碰我们新起的文件名 => 零冲突。
2. **必须改上游文件时只做附加式改动**：新增字段 / 新增 binding / 新增分支 / 新增可选接口成员，不改写上游既有逻辑行（§2 表 #2~#5、#7、#8 均如此）。唯一例外 #9 改的是上游预留未实现的 TODO 分支。
3. **每条差异必须当天录台账**：`bash scripts/diff-upstream.sh` 必须保持「未录 0 条」。新增自研文件后先补录再提交；护栏红着收工 = 给未来的升级埋雷。

---

## 6. 不得引入的代码

| 仓库 | 许可证 | 原因 |
|---|---|---|
| FreeTimeGS | AGPL-3.0 | 强传染，拷贝即要求全产品 AGPL |
| 4DGT | CC BY-NC 4.0 | 禁商用 |

这两者只允许**阅读语义定义**，禁止把实现拷贝进 `4dgs-viewer/src` 或 `frontend/src`。
提交前自检：`grep -rn "freetime\|FreeTimeGsVanilla\|4DGT" 4dgs-viewer/src frontend/src` 必须为空。
