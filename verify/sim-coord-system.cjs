/**
 * 坐标系数值仿真：不开 GPU，复刻 Visionary app 路径的相机/投影链条，
 * 判断「世界 +Y 的点」最终落在屏幕上方还是下方，从而定位倒立真因。
 *
 * 逐行对照：
 *   controls/orbit.ts:23  lookAtW2C      (相机 +Z 前向, 局部 +Y 对齐世界上方)
 *   camera/perspective.ts:147 world2view (R_wc 当 world->camera)
 *   camera/perspective.ts:167 buildProj  (ndc.y 与 y_cam 同号)
 *   preprocess/gaussian_preprocessor.ts:272  projY = VIEWPORT_Y_FLIP * proj
 *   WebGPU 视口：ndc.y = +1 → 屏幕顶部
 */
const { mat3, mat4, vec3, quat } = require("gl-matrix");

const WORLD_UP = vec3.fromValues(0, 1, 0);
const VIEWPORT_Y_FLIP = mat4.fromValues(1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);

function lookAtW2C(forwardWorld, upWorld) {
  const f = vec3.normalize(vec3.create(), forwardWorld);
  let uDes = vec3.sub(vec3.create(), upWorld, vec3.scale(vec3.create(), f, vec3.dot(upWorld, f)));
  vec3.normalize(uDes, uDes);
  const q1 = quat.rotationTo(quat.create(), vec3.fromValues(0, 0, 1), f);
  const up1 = vec3.transformQuat(vec3.create(), vec3.fromValues(0, 1, 0), q1);
  const up1p = vec3.sub(vec3.create(), up1, vec3.scale(vec3.create(), f, vec3.dot(up1, f)));
  vec3.normalize(up1p, up1p);
  const c = Math.max(-1, Math.min(1, vec3.dot(up1p, uDes)));
  let ang = Math.acos(c);
  const cross = vec3.cross(vec3.create(), up1p, uDes);
  ang *= vec3.dot(cross, f) >= 0 ? 1 : -1;
  const q2 = quat.setAxisAngle(quat.create(), f, ang);
  const qCW = quat.multiply(quat.create(), q2, q1);
  return quat.invert(quat.create(), qCW);
}

function world2view(R_wc, C) {
  const V = mat4.create();
  const R = mat3.create();
  mat3.fromQuat(R, R_wc);
  for (let i = 0; i < 9; i++) V[i] = R[i];
  for (let i = 9; i < 12; i++) V[i] = 0;
  const t = vec3.transformMat3(vec3.create(), C, R);
  V[12] = -t[0]; V[13] = -t[1]; V[14] = -t[2]; V[15] = 1;
  return V;
}

function buildProj(znear, zfar, fovx, fovy) {
  const tanHalfY = Math.tan(fovy * 0.5), tanHalfX = Math.tan(fovx * 0.5);
  const top = tanHalfY * znear, bottom = -top, right = tanHalfX * znear, left = -right;
  const out = mat4.create();
  out[0] = 2 * znear / (right - left);
  out[5] = 2 * znear / (top - bottom);
  out[8] = (right + left) / (right - left);
  out[9] = (top + bottom) / (top - bottom);
  out[11] = 1;
  out[10] = zfar / (zfar - znear);
  out[14] = -(zfar * znear) / (zfar - znear);
  out[15] = 0;
  return out;
}

/** 把世界点投到屏幕，返回 ndc.y（+1 = 屏幕顶部） */
function ndcY(p, V, P, applyFlip) {
  const cam = vec4Apply(V, p);
  let clip = vec4Apply(P, cam);
  if (applyFlip) clip = vec4Apply(VIEWPORT_Y_FLIP, clip);
  return clip[1] / clip[3];
}
function vec4Apply(m, p) {
  const x = p[0], y = p[1], z = p[2], w = p[3] === undefined ? 1 : p[3];
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12] * w,
    m[1] * x + m[5] * y + m[9] * z + m[13] * w,
    m[2] * x + m[6] * y + m[10] * z + m[14] * w,
    m[3] * x + m[7] * y + m[11] * z + m[15] * w,
  ];
}

const C = vec3.fromValues(0, 1.2, 4.2);
const center = vec3.fromValues(0, 0, 0);
const forward = vec3.normalize(vec3.create(), vec3.sub(vec3.create(), center, C));
const rotQ = lookAtW2C(forward, WORLD_UP);
const V = world2view(rotQ, C);

// camera-manager: 水平 FOV 45°，aspect = w/h，垂直 FOV = 45/aspect（见 camera-manager.ts:43-56）
const fovx = (45 * Math.PI) / 180;
const aspect = 1280 / 720;
const fovy = fovx / aspect;
const dist = vec3.distance(C, center);
const P = buildProj(0.1, (dist + 3) * 1.5, fovx, fovy);

// 火箭归一化后的关键点（world extent 136，center (0,38,0)，s=2/136）
const s = 2 / 136;
const ground = [0, (0 - 38) * s, 0, 1];        // 地面 y_world≈0 → 归一化 -0.559
const towerTop = [0, (76 - 38) * s, 0, 1];     // 塔顶 y_world≈76 → 归一化 +0.559
const midTower = [0, (38 - 38) * s, 0, 1];

for (const flip of [true, false]) {
  const label = flip ? "preprocess 应用 VIEWPORT_Y_FLIP（现状）" : "去掉 Y_FLIP（假设修复）";
  const gy = ndcY(ground, V, P, flip);
  const ty = ndcY(towerTop, V, P, flip);
  console.log(
    `${label}\n  地面 ndc.y=${gy.toFixed(4)}  塔顶 ndc.y=${ty.toFixed(4)}  → ` +
      (ty > gy ? "塔顶在屏幕上方（正立 ✓）" : "塔顶在屏幕下方（颠倒 ✗）")
  );
}

// ---- 关键：GaussianModel.getTransformMatrix() 的 opencvCorrection ----------
// app/GaussianModel.ts:179-188
//   const opencvCorrection = new THREE.Matrix4().makeScale(1, -1, -1);
//   opencvCorrection.premultiply(matrix);   // = diag(1,-1,-1) * TRS
// TRS 为默认（无旋转/缩放/平移）时，模型矩阵恒为 diag(1,-1,-1) = 绕 X 轴 180°。
// 这是给「OpenCV 系（Y 向下 / Z 向前）」资产做的修正；我们的 ONNX 来自 4DV 的
// Y-up 世界系（settings.json 相机 position[0,40,120]→target[0,40,0] 同高平视），
// 再被转 180° → 上下颠倒 + 前后颠倒。
const ENGINE_M = mat4.fromValues(1, 0, 0, 0, 0, -1, 0, 0, 0, 0, -1, 1e-9, 0, 0, 0, 1);
ENGINE_M[10] = -1;
ENGINE_M[14] = 0;
const IDENT = mat4.fromValues(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);

function reportWithModel(label, M) {
  const g = ndcY(vec4Apply(M, ground), V, P, true);
  const t = ndcY(vec4Apply(M, towerTop), V, P, true);
  const m = ndcY(vec4Apply(M, midTower), V, P, true);
  console.log(
    `${label}\n  地面 ndc.y=${g.toFixed(4)}  塔身=${m.toFixed(4)}  塔顶 ndc.y=${t.toFixed(4)}  → ` +
      (t > g ? "塔顶在屏幕上方（正立 ✓）" : "塔顶在屏幕下方（颠倒 ✗）")
  );
}

reportWithModel("引擎默认 model = diag(1,-1,-1)（opencvCorrection，现状）", ENGINE_M);
reportWithModel("把 model 改成 identity（抵消 opencvCorrection）", IDENT);

// 相机是否真的在模型上方俯视（排除"从下往上看"这种误判）
console.log(
  `\n相机位置 ${C.map((v) => v.toFixed(2)).join(",")}  center ${center.map((v) => v.toFixed(2)).join(",")}` +
    `  距离 ${dist.toFixed(2)}`
);
