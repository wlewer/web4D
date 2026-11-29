const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const fails=[]; page.on('response', r=>{ if (/visionary.*\.png/.test(r.url())) fails.push(r.status()+' '+r.url()); });
  await page.goto('http://127.0.0.1:5180/engine/assets-lab.html#wall', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(6000);
  const imgs = await page.evaluate(() => [...document.querySelectorAll('#wallGrid .wall-card img')].filter(i=>/visionary/.test(i.src)).map(i=>({src:i.src, w:i.naturalWidth})));
  console.log(JSON.stringify({ imgs, fails }, null, 2));
  await browser.close();
})();
