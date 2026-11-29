/* P1-4 最终运行时取证：只在「主资产默认播放路径」上证明两件事真的被消费：
 *   ① manifest.view_details 的 COLMAP 真实方位角（forceUniformAzimuth 为阴性对照）
 *   ② sigmoid 压缩后的视角权重（forceLinearViewWeight 为阴性对照）
 *
 * 与 probe_pose_warp_viewer.cjs 的区别：那个探针验证的是 16 视角实验资产（已否决），
 * 本探针只跑默认 8×30 主资产，验证用户实际打开时看到的东西。
 *
 * 像素判据（不是只看 DOM）：
 *   - quarter（view=0.25/8，alpha=0.25）：new 用 w=sigmoid(0.25)=0.149146，
 *     old 用线性 w=0.25 → 两张真实帧的加权和不同，像素必须显著变化。
 *   - midpoint（view=0.5/8，alpha=0.5）：sigmoid(0.5)=0.5 → 新旧必须逐像素一致，
 *     这是内建阴性对照：证明差异只来自权重函数，不是时间轴/自动环绕/加载抖动。
 *   - new quarter 必须 ≈ (1-w)*纯 v0 + w*纯 v1，证明没有引入任何 warp 伪影。
 *
 * 前置：start-4dgs.bat --web4d 起 :8001/:5174。
 * 运行：NODE_PATH=/d/HBuilderProjects/web3D/node_modules node verify/probe_p1_4_final.cjs
 */
const { chromium } = require('playwright');
const { PNG } = require('pngjs');
const fs = require('fs');

const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:5180';
const PID = process.env.PROBE_PROJECT || '82e0fdfb-4ad2-4566-9eea-abc8bc9f9a28';
const AID = process.env.PROBE_ASSET || '8ef88d3b-eb41-4002-bfe4-8fa1216548c6';
const DIR = 'D:/HBuilderProjects/web4D/verify/out/audit';
const URL = `${BASE}/player?project=${PID}&asset=${AID}`;
fs.mkdirSync(DIR, { recursive: true });

const QUARTER = 0.25 / 8; // alpha = 0.25 → sigmoid = 0.149146
const MID = 0.5 / 8;      // alpha = 0.5  → sigmoid = 0.5
const PURE0 = 0;
const PURE1 = 1 / 8;

function pixels(file) {
  return PNG.sync.read(fs.readFileSync(file));
}
function meanAbsDiff(a, b) {
  if (a.width !== b.width || a.height !== b.height) return Infinity;
  let sum = 0, big = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    const d = (Math.abs(a.data[i] - b.data[i])
      + Math.abs(a.data[i + 1] - b.data[i + 1])
      + Math.abs(a.data[i + 2] - b.data[i + 2])) / 3;
    sum += d;
    if (d > 8) big++;
  }
  const n = a.data.length / 4;
  return { mean: +(sum / n).toFixed(4), changed_gt8: +(big / n).toFixed(4) };
}
function weighted(a, b, w, out) {
  const p = new PNG({ width: a.width, height: a.height });
  for (let i = 0; i < a.data.length; i += 4) {
    for (let c = 0; c < 3; c++) p.data[i + c] = Math.round(a.data[i + c] * (1 - w) + b.data[i + c] * w);
    p.data[i + 3] = 255;
  }
  if (out) fs.writeFileSync(out, PNG.sync.write(p));
  return p;
}

async function setRange(page, label, value) {
  await page.locator(`[aria-label="${label}"]`).evaluate((el, v) => {
    // 探针专用：放开 step，否则 0.03125 / 0.0625 会被浏览器吸附成 0.03 / 0.06，
    // alpha 不再是精确的 0.25 / 0.5，中点阴性对照就会假红。
    el.setAttribute('step', 'any');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(el, String(v));
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}

async function runCase(browser, tag, flags) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  if (Object.keys(flags).length) {
    await ctx.addInitScript((f) => { window.__web4dDebug = f; }, flags);
  }
  const page = await ctx.newPage();
  const errors = [], frameReqs = new Set(), manifestHits = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 180)); });
  page.on('pageerror', (e) => errors.push('PAGEERROR ' + String(e.message).slice(0, 180)));
  page.on('request', (r) => {
    if (r.url().includes('/frames/')) frameReqs.add(r.url());
    if (r.url().includes('manifest.json')) manifestHits.push(r.url());
  });

  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(2500);
  const assetText = await page.locator('select[aria-label="生成资产"]').evaluate(
    (el) => el.options[el.selectedIndex]?.text || '');
  const btn = page.getByRole('button', { name: '加载生成素材' });
  if (!(await btn.isDisabled())) await btn.click();
  await page.waitForTimeout(6000);

  // 冻结双轴：暂停时间轴 + 关自动环绕 + t=0，避免时间帧/环绕污染像素比对
  const pause = page.locator('button[title="暂停时间轴"]');
  if (await pause.count()) await pause.click().catch(() => {});
  else await page.getByRole('button', { name: '暂停' }).click().catch(() => {});
  const auto = page.locator('input[type=checkbox]').first();
  if (await auto.count() && await auto.isChecked()) await auto.uncheck();
  await setRange(page, '播放时间轴', 0);
  await page.waitForTimeout(900);

  const capture = async (name, view) => {
    await setRange(page, '4DGS 视角轴', view);
    await page.waitForTimeout(1900); // 惯性 k=8，1.9s 后残差 < 3e-7
    const file = `${DIR}/p1-4-final-${tag}-${name}.png`;
    await page.locator('canvas').first().screenshot({ path: file });
    return file;
  };

  const quarter = await capture('quarter', QUARTER);
  const midpoint = await capture('midpoint', MID);
  const pure0 = await capture('pure0', PURE0);
  const pure1 = await capture('pure1', PURE1);

  const ui = await page.evaluate(() => ({
    poseBadge: !!document.querySelector('span[title*="P1-4 位姿已接"]')
      || [...document.querySelectorAll('span')].some(
        (s) => (s.textContent || '').trim().startsWith('视角') && (s.textContent || '').includes('位姿')),
    viewSlider: document.querySelector('[aria-label="4DGS 视角轴"]')?.value,
    timeSlider: document.querySelector('[aria-label="播放时间轴"]')?.value,
    stats: { ...(window.__web4dStats || {}) },
  }));
  await ctx.close();
  return { tag, flags, assetText, errors, frameRequests: frameReqs.size,
    manifestHits: manifestHits.slice(0, 3), ui, files: { quarter, midpoint, pure0, pure1 } };
}

(async () => {
  const browser = await chromium.launch({ headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const neu = await runCase(browser, 'new', {});
  const old = await runCase(browser, 'old', {
    forceUniformAzimuth: true, forceLinearViewWeight: true,
  });

  // 位姿感知插值的纯函数单测：直接 import Vite 转译后的真实 interp.ts
  const page = await browser.newPage();
  await page.goto(`${BASE}/player`, { waitUntil: 'domcontentloaded' });
  const unit = await page.evaluate(async () => {
    const m = await import('/src/lib/interp.ts');
    const eq = (a, b) => Math.abs(a - b) < 1e-6;
    const uneven = [10, 60, 150, 250];       // az0 ≠ 0：能抓出「a1 写死 360」的错
    const wrap = m.viewBlendByAzimuth(3.5, 4, uneven); // theta=315° → a0=250, a1=370
    const even = Array.from({ length: 8 }, (_, i) => i * 45);
    const evenOk = [0.1, 1.5, 3.7, 7.2, 7.9].every((v) => {
      const a = m.viewBlendByAzimuth(v, 8, even), b = m.viewBlend(v, 8);
      return a.vi0 === b.vi0 && a.vi1 === b.vi1 && eq(a.alpha, b.alpha);
    });
    return {
      wrap_alpha: wrap.alpha,
      wrap_correct: wrap.vi0 === 3 && wrap.vi1 === 0 && eq(wrap.alpha, 65 / 120),
      hardcoded_360_would_be: 65 / 110,
      even_matches_old: evenOk,
      invalid_falls_back: (() => {
        const b = m.viewBlend(1.5, 4);
        const a = m.viewBlendByAzimuth(1.5, 4, [10, 150, 60, 250]);
        return a.vi0 === b.vi0 && a.vi1 === b.vi1 && eq(a.alpha, b.alpha);
      })(),
      w_quarter: m.sharpenViewAlpha(0.25),
      w_mid: m.sharpenViewAlpha(0.5),
      w_linear_k0: m.sharpenViewAlpha(0.25, 0),
    };
  });
  await page.close();
  await browser.close();

  const P = (f) => pixels(f);
  const dQuarter = meanAbsDiff(P(neu.files.quarter), P(old.files.quarter));
  const dMid = meanAbsDiff(P(neu.files.midpoint), P(old.files.midpoint));
  const expectedNew = weighted(P(neu.files.pure0), P(neu.files.pure1), unit.w_quarter,
    `${DIR}/p1-4-final-expected-new.png`);
  const expectedOld = weighted(P(old.files.pure0), P(old.files.pure1), 0.25,
    `${DIR}/p1-4-final-expected-old.png`);
  const fitNew = meanAbsDiff(P(neu.files.quarter), expectedNew);
  const fitOld = meanAbsDiff(P(old.files.quarter), expectedOld);

  const verdicts = {
    '主资产默认路径确实消费 COLMAP 位姿': {
      pass: neu.ui.poseBadge === true && old.ui.poseBadge === false
        && neu.assetText.includes('8视角') && !neu.assetText.includes('已否决'),
      new_badge: neu.ui.poseBadge, old_badge: old.ui.poseBadge, asset: neu.assetText,
      negative_control: '打开 forceUniformAzimuth（回到等间隔索引）后「· 位姿」必须消失 → 变红',
    },
    'sigmoid 权重在 0.25 处确实改变画面': {
      pass: dQuarter.mean > 1.0,
      mean_abs_diff: dQuarter.mean, changed_gt8: dQuarter.changed_gt8,
      w_sigmoid: unit.w_quarter, w_linear: 0.25,
      negative_control: '打开 forceLinearViewWeight 后两图像素必须显著不同；若恒等则该项变红',
    },
    '中点 0.5 处新旧逐像素一致（内建阴性对照）': {
      pass: dMid.mean < 1.0,
      mean_abs_diff: dMid.mean, changed_gt8: dMid.changed_gt8, w: unit.w_mid,
      negative_control: 'sigmoid 若没归一化到 w(0.5)=0.5，中点也会变 → 变红',
    },
    '两路真实帧加权和拟合（无 warp 伪影）': {
      pass: fitNew.mean < 4 && fitOld.mean < 4 && fitNew.mean < fitOld.mean + 2,
      new_fit_mean: fitNew.mean, old_fit_mean: fitOld.mean,
      negative_control: '若引入光流 warp，画面不再是两真实帧的线性组合，拟合误差必须放大 → 变红',
    },
    '非等间隔 + az0≠0 环形末段 + 非法契约回退': {
      pass: unit.wrap_correct && unit.even_matches_old && unit.invalid_falls_back
        && Math.abs(unit.w_quarter - 0.149146) < 1e-5 && Math.abs(unit.w_linear_k0 - 0.25) < 1e-9,
      wrap_alpha: unit.wrap_alpha, hardcoded_360_would_be: unit.hardcoded_360_would_be,
      even_matches_old: unit.even_matches_old, invalid_falls_back: unit.invalid_falls_back,
      w_quarter: unit.w_quarter, w_mid: unit.w_mid, w_linear_k0: unit.w_linear_k0,
      negative_control: 'a1 写死 360 → 0.590909 ≠ 0.541667；k=0 不退化为线性 → 必须变红',
    },
    '主资产 0 运行时错误 / 帧可达 / 时间轴已冻结': {
      pass: neu.errors.length === 0 && old.errors.length === 0
        && neu.frameRequests > 0 && old.frameRequests > 0
        && neu.ui.timeSlider === '0' && old.ui.timeSlider === '0'
        && neu.manifestHits.some((u) => u.includes('watch-multicam/manifest.json')),
      new_errors: neu.errors, old_errors: old.errors,
      new_frames: neu.frameRequests, old_frames: old.frameRequests,
      new_time: neu.ui.timeSlider, old_time: old.ui.timeSlider,
      negative_control: '任一黑屏 / 报错 / 误加载已否决资产 → 变红',
    },
  };

  const payload = {
    env: 'headless Chromium / SwiftShader（像素判据与渲染器无关；耗时类数值不采信）',
    url: URL, quarter_view: QUARTER, mid_view: MID,
    verdicts, unit, cases: { new: neu, old },
    screenshots: [neu.files.quarter, old.files.quarter, neu.files.midpoint,
      `${DIR}/p1-4-final-expected-new.png`, `${DIR}/p1-4-final-expected-old.png`],
  };
  fs.writeFileSync(`${DIR}/p1-4-final-runtime-report.json`, JSON.stringify(payload, null, 2));
  const fails = Object.entries(verdicts).filter(([, v]) => !v.pass).map(([k]) => k);
  console.log(JSON.stringify({
    verdicts: Object.fromEntries(Object.entries(verdicts).map(([k, v]) => [k, v.pass])),
    highlights: { d_quarter: dQuarter, d_mid: dMid, fit_new: fitNew, fit_old: fitOld, unit },
  }, null, 2));
  console.log(fails.length ? 'FAIL: ' + fails.join(' | ') : 'ALL PASS (6/6)');
  process.exit(fails.length ? 1 : 0);
})().catch((e) => { console.error('PROBE_FAIL', e); process.exit(1); });
