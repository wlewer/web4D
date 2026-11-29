const { chromium } = require('playwright');
const HQ = '/dv/4dgs/demo/wedding/200w+sh2_v2/00.c.ply,/dv/4dgs/demo/wedding/200w+sh2_v2/01.c.ply';
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const reqs = [];
  page.on('request', (r) => { const u = r.url(); if (/\.(c\.ply|wasm)/.test(u)) reqs.push(u.replace('http://127.0.0.1:5180', '').slice(0, 100)); });
  page.on('requestfailed', (r) => { if (/\.c\.ply/.test(r.url())) reqs.push('FAIL ' + r.url().slice(-60)); });
  await page.goto(`http://127.0.0.1:5180/dv/viewer/?showdemo=4dv&content=${encodeURIComponent(HQ)}&nowheel&lang=en&autostart=1`, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(30000);
  const dom = await page.evaluate(() => ({ text: document.body.innerText.replace(/\s+/g,' ').slice(0,120), canvases: document.querySelectorAll('canvas').length }));
  console.log(JSON.stringify({ reqs: reqs.slice(0,10), reqCount: reqs.length, dom }, null, 2));
  await page.screenshot({ path: 'verify/diag-content-hq-prefixed.png' });
  await browser.close();
})();
