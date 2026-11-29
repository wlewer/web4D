/**
 * 自有渲染器（4dgs-viewer）验收：4DV 真实 4DGS 资产是否真的出画面。
 * 覆盖：初始画面 / 三个时间点 / 拖拽视角 / console error / 外部请求 / 模型切换。
 */
const { chromium } = require('C:/Users/boston/.workbuddy/binaries/node/workspace/node_modules/playwright');
const fs = require('fs');

const KEY = process.argv[2] || 'real';
const TAG = process.argv[3] || KEY;
const OUT = 'D:/HBuilderProjects/web4D/verify';
const URL_ = `http://127.0.0.1:5180/engine/?model=${KEY}`;

(async () => {
  const browser = await chromium.launch({
    headless: false, channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const logs = [], errs = [], external = [], r404 = [];
  page.on('console', m => {
    const s = m.type() + ': ' + m.text().slice(0, 300);
    logs.push(s);
    if (m.type() === 'error') errs.push(s);
  });
  page.on('pageerror', e => errs.push('pageerror: ' + String(e).slice(0, 300)));
  page.on('request', r => {
    if (!r.url().startsWith('http://127.0.0.1:5180/engine')) external.push(r.url());
  });
  page.on('response', r => { if (r.status() === 404) r404.push(r.url()); });

  await page.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForTimeout(14000);
  await page.screenshot({ path: `${OUT}/real4dgs-${TAG}-t0.png` });

  const state = async () => page.evaluate(() => ({
    status: (document.getElementById('statusLine') || {}).textContent,
    fps: (document.getElementById('fps') || {}).textContent,
    points: (document.getElementById('pointCount') || {}).textContent,
    asset: (document.getElementById('assetName') || {}).textContent,
    t: (document.getElementById('timeValue') || {}).textContent,
    canvases: document.querySelectorAll('canvas').length,
    errorModal: !(document.getElementById('errorModal') || {}).classList?.contains('hidden'),
  }));
  console.log('[state-t0]', JSON.stringify(await state()));

  // 定格三个时间点（暂停后手动设滑块）
  for (const t of [0.25, 0.5, 0.85]) {
    await page.evaluate((v) => {
      const s = document.getElementById('timeSlider');
      s.value = String(v);
      s.dispatchEvent(new Event('input', { bubbles: true }));
    }, t);
    await page.waitForTimeout(2600);
    await page.screenshot({ path: `${OUT}/real4dgs-${TAG}-t${String(t).replace('.', '')}.png` });
    console.log(`[state-t${t}]`, JSON.stringify(await state()));
  }

  // 拖拽视角 → 证明是真 3D 而非 2D 贴图
  await page.mouse.move(640, 400);
  await page.mouse.down();
  for (let i = 0; i < 18; i++) { await page.mouse.move(640 + i * 20, 400 + i * 4); await page.waitForTimeout(30); }
  await page.mouse.up();
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `${OUT}/real4dgs-${TAG}-orbit.png` });

  const summary = {
    key: KEY, url: URL_, state: await state(),
    errors: errs, external, r404,
    logsTail: logs.slice(-35),
  };
  fs.writeFileSync(`${OUT}/real4dgs-${TAG}.json`, JSON.stringify(summary, null, 2));
  console.log('=== SUMMARY ===');
  console.log('errors=', errs.length, ' external=', external.length, ' 404=', r404.length);
  errs.slice(0, 8).forEach(e => console.log('  ERR', e));
  console.log('=== LOGS (last 18) ===');
  logs.slice(-18).forEach(l => console.log(' ', l));
  await browser.close();
})().catch(e => { console.error('FATAL', e); process.exit(1); });
