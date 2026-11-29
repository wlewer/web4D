/* P1-4 运行时取证：16 视角位姿资产真渲染 + 角度插值单测 + 新旧同角度截图对照。
 *
 * 前置：web4D :8001 后端 + :5174 前端（VITE_PROXY_TARGET=:8001），
 *       tools/build_pose_warped_frames.py --register 已注册 16 视角资产。
 * 运行：NODE_PATH=/d/HBuilderProjects/web3D/node_modules node verify/probe_pose_warp_viewer.cjs
 */
const { chromium } = require('playwright');
const fs = require('fs');

const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:5180';
const PID = process.env.PROBE_PROJECT || '82e0fdfb-4ad2-4566-9eea-abc8bc9f9a28';
const OLD_AID = process.env.PROBE_OLD_ASSET || '8ef88d3b-eb41-4002-bfe4-8fa1216548c6';
const NEW_AID = process.env.PROBE_NEW_ASSET || '11427a82-694c-4d3e-aa66-ba72ce3b3f67';
const DIR = 'D:/HBuilderProjects/web4D/verify/out/audit';
// 旧资产 view=1/16 是 0°→45° 的正中间；新资产同一角度命中 v001 合成实像。
const MID_VIEW = 1 / 16;

function setRange(page, label, value) {
  return page.locator(`[aria-label="${label}"]`).evaluate((el, v) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(el, String(v));
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}

async function runCase(browser, aid, tag) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  const failed = [];
  const frameReqs = new Set();
  const manifestHits = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
  page.on('pageerror', (e) => errors.push('PAGEERROR ' + String(e.message).slice(0, 200)));
  page.on('requestfailed', (r) => failed.push(r.url().slice(-90) + ' ' + (r.failure()?.errorText || '')));
  page.on('request', (r) => {
    if (r.url().includes('/frames/')) frameReqs.add(r.url());
    if (r.url().includes('manifest.json')) manifestHits.push(r.url());
  });

  await page.goto(`${BASE}/player?project=${PID}&asset=${aid}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(3200);
  const assetText = await page.locator('select[aria-label="生成资产"]').evaluate(
    (el) => el.options[el.selectedIndex]?.text || '');
  const btn = page.getByRole('button', { name: '加载生成素材' });
  if (!(await btn.isDisabled())) await btn.click();
  await page.waitForTimeout(5500);

  // 冻结时间轴到 t=0，避免两资产对比时时间帧不同
  const pause = page.locator('button[title="暂停时间轴"]');
  if (await pause.count()) await pause.click().catch(() => {});
  await setRange(page, '播放时间轴', 0);
  await setRange(page, '4DGS 视角轴', MID_VIEW);
  await page.waitForTimeout(1800);

  const view = await page.evaluate(() => ({
    stats: window.__web4dStats || {},
    body: document.body.innerText.slice(0, 900),
    // 不能查 body.innerText：资产下拉的选项文本里本就含「位姿视差补偿」，
    // 会让旧资产误判为已接位姿。只读视角读数 span 自己。
    poseBadge: !!document.querySelector('span[title*="P1-4 位姿已接"]')
      || [...document.querySelectorAll('span')].some(
        (s) => (s.textContent || '').trim().startsWith('视角') && (s.textContent || '').includes('位姿')),
    viewSlider: document.querySelector('[aria-label="4DGS 视角轴"]')?.value,
    timeSlider: document.querySelector('[aria-label="播放时间轴"]')?.value,
  }));
  await page.screenshot({ path: `${DIR}/pose-warp-viewer-${tag}.png` });
  await page.close();
  return {
    tag, assetText, manifestHits: manifestHits.slice(0, 4),
    frameRequests: frameReqs.size, errors, failed: failed.slice(0, 5), view,
  };
}

(async () => {
  fs.mkdirSync(DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const oldCase = await runCase(browser, OLD_AID, 'old8');
  const newCase = await runCase(browser, NEW_AID, 'new16');

  // 直接对 Vite 转译后的 interp.ts 做纯逻辑单测（非等间隔 = 阴性对照主证据）
  const page = await browser.newPage();
  await page.goto(`${BASE}/player`, { waitUntil: 'domcontentloaded' });
  const unit = await page.evaluate(async () => {
    const m = await import('/src/lib/interp.ts');
    const eq = (a, b) => Math.abs(a - b) < 1e-6;
    const uneven = [0, 30, 90, 180, 270];
    const byAz = m.viewBlendByAzimuth(1.5, 5, uneven);   // theta=108° → 90~180
    const byIndex = m.viewBlend(1.5, 5);                  // 旧写法按索引
    const even = Array.from({ length: 8 }, (_, i) => i * 45);
    const evenByAz = m.viewBlendByAzimuth(1.5, 8, even);
    const evenOld = m.viewBlend(1.5, 8);
    const wrap = m.viewBlendByAzimuth(7.7777778, 8, even); // theta≈350°，环形末段
    const broken = m.viewBlendByAzimuth(1.5, 5, [0, 90, 30, 180, 270]);
    return {
      uneven_result: byAz,
      old_index_result: byIndex,
      uneven_differs_from_old: byAz.vi0 !== byIndex.vi0 || byAz.vi1 !== byIndex.vi1,
      uneven_alpha_correct: eq(byAz.alpha, 0.2),
      even_matches_old: evenByAz.vi0 === evenOld.vi0 && evenByAz.vi1 === evenOld.vi1
        && eq(evenByAz.alpha, evenOld.alpha),
      wrap_result: wrap,
      wrap_correct: wrap.vi0 === 7 && wrap.vi1 === 0 && eq(wrap.alpha, 35 / 45),
      broken_falls_back: broken.vi0 === byIndex.vi0 && broken.vi1 === byIndex.vi1,
      azimuthAt_mid: m.azimuthAt(1 / 16, Array.from({ length: 16 }, (_, i) => i * 22.5)),
    };
  });
  await page.close();
  await browser.close();

  const newStats = newCase.view.stats;
  const verdicts = {
    '位姿角度插值：非等间隔按真实角距选视角': {
      pass: unit.uneven_differs_from_old && unit.uneven_alpha_correct,
      ...unit,
      negative_control: '改回旧 viewBlend(按索引) 时 vi0/vi1 必须不同 → 变红',
    },
    '等间隔时与旧插值完全一致（零回归）': {
      pass: unit.even_matches_old && unit.wrap_correct,
      even_matches_old: unit.even_matches_old, wrap: unit.wrap_result,
      negative_control: '删掉等间隔兼容会让旧资产画面错乱 → 变红',
    },
    '环形末段与非法位姿契约': {
      pass: unit.wrap_correct && unit.broken_falls_back,
      wrap_correct: unit.wrap_correct, broken_falls_back: unit.broken_falls_back,
      negative_control: 'a1 写死 360 会让 315°→0° 段 alpha 越界 → 变红',
    },
    '新资产 UI 显示位姿读数': {
      pass: newCase.view.poseBadge && !oldCase.view.poseBadge,
      new: newCase.view.poseBadge, old: oldCase.view.poseBadge,
      negative_control: 'manifest 删掉 view_details 后「位姿」标记必须消失 → 变红',
    },
    '16 视角动态时间窗：驻留峰值 ≤48': {
      pass: (newStats.cachePeak || 999) <= 48 && (newStats.imgErrors || 0) === 0,
      cache_peak: newStats.cachePeak, img_errors: newStats.imgErrors,
      cached_frames: newStats.cachedFrames, evictions: newStats.imgEvictions,
      negative_control: '沿用固定 5 时刻窗口会要 80 张、被反复驱逐 → 变红',
    },
    '两资产同角度均正常出画、0 运行时错误': {
      pass: oldCase.frameRequests > 0 && newCase.frameRequests > 0
        && oldCase.errors.length === 0 && newCase.errors.length === 0
        && newCase.manifestHits.some((u) => u.includes('posewarp')),
      old_frames: oldCase.frameRequests, new_frames: newCase.frameRequests,
      old_errors: oldCase.errors, new_errors: newCase.errors,
      new_manifest: newCase.manifestHits,
      negative_control: '任一资产黑屏 / 报错 / 加载了旧 manifest → 变红',
    },
  };
  const payload = {
    mid_view: MID_VIEW, verdicts, unit,
    cases: { old: oldCase, new: newCase },
    screenshots: [`${DIR}/pose-warp-viewer-old8.png`, `${DIR}/pose-warp-viewer-new16.png`],
  };
  fs.writeFileSync(`${DIR}/pose-warp-viewer-report.json`, JSON.stringify(payload, null, 2));
  console.log(JSON.stringify({ verdicts, highlights: {
    old_asset: oldCase.assetText, new_asset: newCase.assetText,
    old_frames: oldCase.frameRequests, new_frames: newCase.frameRequests,
    cache_peak: newStats.cachePeak, img_errors: newStats.imgErrors,
    azimuthAt_mid: unit.azimuthAt_mid,
  } }, null, 2));
  const fails = Object.entries(verdicts).filter(([, v]) => !v.pass).map(([k]) => k);
  console.log(fails.length ? 'FAIL: ' + fails.join(' | ') : 'ALL PASS');
})().catch((e) => { console.error('PROBE_FAIL', e); process.exit(1); });
