// 最小诊断：原厂播放器当前是否还能自动装载 wedding demo（无任何注入/路由）。
const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errs = [];
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text().slice(0, 200)); });
  page.on('pageerror', (e) => errs.push('pageerror ' + String(e).slice(0, 200)));
  const reqs = [];
  page.on('request', (r) => { const u = r.url(); if (/api\/v1|\.c\.ply|\.wasm/.test(u)) reqs.push(u.slice(0, 140)); });
  await page.goto('http://127.0.0.1:5180/dv/viewer/wedding?nowheel&lang=en&showdemo=4dv', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(14000);
  const dom = await page.evaluate(() => ({
    text: document.body.innerText.slice(0, 600),
    buttons: [...document.querySelectorAll('button')].map((b) => b.innerText.trim()).filter(Boolean).slice(0, 20),
    canvases: document.querySelectorAll('canvas').length,
  }));
  console.log(JSON.stringify({ reqs, errs: errs.slice(0, 10), dom }, null, 2));
  await page.screenshot({ path: 'verify/diag-dv-plain.png' });
  await browser.close();
})();
