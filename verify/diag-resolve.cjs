const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--enable-unsafe-webgpu','--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const logs = [], reqs = [];
  page.on('console', (m) => logs.push(m.text().slice(0, 220)));
  page.on('request', (r) => { if (/web4d-boot/.test(r.url())) reqs.push(r.url().replace('http://127.0.0.1:5180','')); });
  await page.goto('http://127.0.0.1:5180/engine/?model=timetalk', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(8000);
  console.log(JSON.stringify({ reqs, logs: logs.filter(l => /resolveAsset|MODEL_URL|timtalk/.test(l)).slice(0,5) }, null, 2));
  await browser.close();
})();
