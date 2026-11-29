const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--enable-unsafe-webgpu','--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const reqs = [];
  page.on('request', (r) => { if (/\.onnx/.test(r.url())) reqs.push(r.url().replace('http://127.0.0.1:5180','')); });
  page.on('response', (r) => { if (/\.onnx/.test(r.url())) reqs.push('  -> ' + r.status()); });
  await page.goto('http://127.0.0.1:5180/engine/?model=timetalk', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(15000);
  const info = await page.evaluate(() => ({ search: location.search, name: document.getElementById('assetName')?.textContent, pts: document.getElementById('pointCount')?.textContent }));
  console.log(JSON.stringify({ info, reqs }, null, 2));
  await browser.close();
})();
