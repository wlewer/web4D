const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--enable-unsafe-webgpu','--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const count = new Map();
  page.on('request', r => { const u=r.url(); if (/\.onnx|\.bin|\.wav/.test(u)) { const k=u.replace('http://127.0.0.1:5180','').split('?')[0]; count.set(k,(count.get(k)||0)+1); } });
  await page.goto('http://127.0.0.1:5180/engine/embed/host.html', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(20000);
  console.log(JSON.stringify([...count.entries()], null, 2));
  await browser.close();
})();
