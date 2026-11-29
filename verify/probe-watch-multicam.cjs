/* 运行时取证：手表 8×30 帧矩阵经 Player「加载生成素材」真渲染。
 * 前置：web4D 后端 :8001 + 前端 :5174（VITE_PROXY_TARGET=:8001），资产已由
 *       tools/import_multicam_dataset.py --register 注册。
 * 运行：NODE_PATH=/d/HBuilderProjects/web3D/node_modules node verify/probe-watch-multicam.cjs
 */
const { chromium } = require('playwright');

const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:5180';
const PID = process.env.PROBE_PROJECT || '82e0fdfb-4ad2-4566-9eea-abc8bc9f9a28';
const AID = process.env.PROBE_ASSET || '8ef88d3b-eb41-4002-bfe4-8fa1216548c6';
const SHOT = 'D:/HBuilderProjects/web4D/verify/watch-multicam-player.png';

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  const frameRequests = new Set();
  const failed = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
  page.on('pageerror', (e) => errors.push('PAGEERROR ' + String(e.message).slice(0, 200)));
  page.on('request', (r) => {
    if (r.url().includes('/outputs/watch-multicam/frames/')) frameRequests.add(r.url());
  });
  page.on('requestfailed', (r) => failed.push(r.url().slice(0, 130) + ' ' + (r.failure()?.errorText || '')));

  await page.goto(`${BASE}/player?project=${PID}&asset=${AID}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(3500);

  const before = await page.evaluate(() => ({
    project: document.querySelector('select[aria-label="项目"]')?.value || '',
    asset: document.querySelector('select[aria-label="生成资产"]')?.value || '',
    assetOptions: [...(document.querySelector('select[aria-label="生成资产"]')?.options || [])].map((o) => o.text),
  }));

  const btn = page.getByRole('button', { name: '加载生成素材' });
  const btnDisabled = await btn.isDisabled().catch(() => null);
  if (!btnDisabled) await btn.click();
  await page.waitForTimeout(6000);

  const after = await page.evaluate(() => ({
    canvases: [...document.querySelectorAll('canvas')].map((c) => ({ w: c.width, h: c.height })),
    bodyText: document.body.innerText.slice(0, 500),
  }));
  await page.screenshot({ path: SHOT });
  const SHOT_ORBIT = SHOT.replace('.png', '-orbit.png');
  const box = await page.locator('canvas').first().boundingBox();
  if (box) {
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx + Math.min(360, box.width / 3), cy, { steps: 12 });
    await page.mouse.up();
    await page.waitForTimeout(1500);
    await page.screenshot({ path: SHOT_ORBIT });
  }
  await browser.close();

  console.log(JSON.stringify({
    url: `${BASE}/player?project=${PID}&asset=${AID}`,
    before,
    loadButtonDisabled: btnDisabled,
    frameRequests: frameRequests.size,
    errors: errors.slice(0, 10),
    failed: failed.slice(0, 6),
    after,
    screenshot: SHOT,
    orbitScreenshot: SHOT_ORBIT,
  }, null, 2));
})().catch((e) => { console.error('PROBE_FAIL', e); process.exit(1); });
