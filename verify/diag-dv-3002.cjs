const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const reqs = [], errs = [];
  page.on('request', (r) => { if (/\.c\.ply|\.4dv/.test(r.url())) reqs.push(r.url().replace('http://127.0.0.1:3002','').slice(0, 80)); });
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text().slice(0, 160)); });
  await page.goto('http://127.0.0.1:3002/viewer/wedding?nowheel&lang=en&showdemo=4dv&autostart=1', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(25000);
  const dom = await page.evaluate(() => ({ text: document.body.innerText.replace(/\s+/g,' ').slice(0,140), canvases: document.querySelectorAll('canvas').length }));
  console.log(JSON.stringify({ reqCount: reqs.length, reqs: reqs.slice(0,6), errs: errs.slice(0,5), dom }, null, 2));
  await page.screenshot({ path: 'verify/diag-dv-3002.png' });
  await browser.close();
})();
