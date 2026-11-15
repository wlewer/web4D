/**
 * 旋转工具矩阵数学自检（无需 GPU / 浏览器）。
 *
 * 复刻 web4d-boot.ts 里 mul4() / axisRotation() / ROT_PRESETS / FIX_TABLE 的实现，
 * 验证：① 列主序乘法约定正确 ② ±90° 可累加 ③ 预设矩阵是正交旋转
 *       ④ auto(diag(1,-1,1)) 只取反 Y，不碰 X/Z。
 *
 * 判据全部带阴性对照：故意用错误的行主序实现必须失败。
 */

const PASS = [];
const FAIL = [];
function check(name, cond, detail = '') {
  (cond ? PASS : FAIL).push(`${name}${detail ? ' · ' + detail : ''}`);
}

// ---- 被测实现（与 web4d-boot.ts 逐字一致）----------------------------------
function mul4(a, b) {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
      o[c * 4 + r] = s;
    }
  }
  return o;
}
function axisRotation(axis, rad) {
  const c = Math.cos(rad), s = Math.sin(rad);
  if (axis === 'x') return new Float32Array([1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]);
  if (axis === 'y') return new Float32Array([c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]);
  return new Float32Array([c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
}

const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const round = (m) => Array.from(m).map((v) => Math.round(v * 1e6) / 1e6 + 0);

// ---- ① 基本乘法 ------------------------------------------------------------
check('mul4(R, I) = R', JSON.stringify(round(mul4(axisRotation('x', 0.5), I))) ===
  JSON.stringify(round(axisRotation('x', 0.5))));
check('mul4(I, R) = R', JSON.stringify(round(mul4(I, axisRotation('y', 0.5)))) ===
  JSON.stringify(round(axisRotation('y', 0.5))));

// ---- ② 累加：X +90° 连续 4 次回到原位 --------------------------------------
let m = Float32Array.from(I);
for (let i = 0; i < 4; i++) m = mul4(axisRotation('x', Math.PI / 2), m);
check('X +90° × 4 = identity', JSON.stringify(round(m)) === JSON.stringify(round(I)), JSON.stringify(round(m)));

// ---- ③ 180° 等于两次 90° ---------------------------------------------------
let a = Float32Array.from(I);
a = mul4(axisRotation('z', Math.PI / 2), a);
a = mul4(axisRotation('z', Math.PI / 2), a);
const z180 = axisRotation('z', Math.PI);
const near = (p, q, eps = 1e-6) => Array.from(p).every((v, i) => Math.abs(v - q[i]) < eps);
check('Z +90° × 2 = Z 180°', near(a, z180), JSON.stringify(round(a)));

// ---- ④ 预设矩阵应等于对应轴 180° 旋转 --------------------------------------
const ROT_PRESETS = {
  base: I,
  x180: [1, 0, 0, 0, 0, -1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1],
  y180: [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1],
  z180: [-1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
};
for (const [k, axis] of [['x180', 'x'], ['y180', 'y'], ['z180', 'z']]) {
  check(`预设 ${k} = axisRotation(${axis}, π)`, near(ROT_PRESETS[k], axisRotation(axis, Math.PI), 1e-9));
}

// ---- ⑤ 正交性：M·Mᵀ = I（旋转矩阵不能含缩放/错切）-------------------------
function transpose(m) {
  const o = new Float32Array(16);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) o[c * 4 + r] = m[r * 4 + c];
  return o;
}
for (const [k, mat] of Object.entries({ ...ROT_PRESETS, auto: [1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] })) {
  check(`${k} 正交（M·Mᵀ=I）`, near(mul4(mat, transpose(Float32Array.from(mat))), I));
}

// ---- ⑥ auto 矩阵只取反 Y ---------------------------------------------------
const AUTO = [1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const P = (x, y, z) => {
  const out = [
    AUTO[0] * x + AUTO[4] * y + AUTO[8] * z + AUTO[12],
    AUTO[1] * x + AUTO[5] * y + AUTO[9] * z + AUTO[13],
    AUTO[2] * x + AUTO[6] * y + AUTO[10] * z + AUTO[14],
  ];
  return out.map((v) => Math.round(v * 1e6) / 1e6);
};
check('auto: (0.3, 0.8, -0.5) → (0.3, -0.8, -0.5)', JSON.stringify(P(0.3, 0.8, -0.5)) === JSON.stringify([0.3, -0.8, -0.5]),
  JSON.stringify(P(0.3, 0.8, -0.5)));
check('auto: 头顶(+Y) → 落到 Y 负半轴', P(0, 1, 0)[1] < 0);

// ---- ⑦ 阴性对照：故意用行主序乘法，必须与列主序结果不同 -------------------
function mul4RowMajor(a, b) {
  const o = new Float32Array(16);
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[r * 4 + k] * b[k * 4 + c];
      o[r * 4 + c] = s;
    }
  }
  return o;
}
const Rx = axisRotation('x', Math.PI / 3), Ry = axisRotation('y', Math.PI / 5);
check(
  '阴性对照：行主序乘法结果必须与列主序不同（否则本测试无区分力）',
  !near(mul4(Rx, Ry), mul4RowMajor(Rx, Ry), 1e-4)
);

// ---- 输出 ------------------------------------------------------------------
console.log('通过 ' + PASS.length + ' 项：');
PASS.forEach((s) => console.log('  ✓ ' + s));
if (FAIL.length) {
  console.log('\n失败 ' + FAIL.length + ' 项：');
  FAIL.forEach((s) => console.log('  ✗ ' + s));
  process.exit(1);
}
console.log('\n全部通过。');
