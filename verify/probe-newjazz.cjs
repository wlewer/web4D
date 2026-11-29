const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--enable-unsafe-webgpu','--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const logs = [];
  page.on('console', (m) => { if (/SH degree|DynamicPointCloud|error/i.test(m.text())) logs.push(m.text().slice(0,120)); });
  await page.goto('http://127.0.0.1:5180/engine/?model=newjazz', { waitUntil: 'domcontentloaded', timeout: 60000 });
  let t = 0;
  for (let i = 0; i < 50; i++) { await page.waitForTimeout(500); t = Number(await page.evaluate(() => document.getElementById('timeValue')?.textContent)) || 0; if (Math.abs(t-0.40)<0.02) break; }
  const hud = await page.evaluate(() => ({ fps: document.getElementById('fps')?.textContent, points: document.getElementById('pointCount')?.textContent, sh: document.getElementById('shDeg')?.textContent, assetSh: document.getElementById('assetSh')?.textContent }));
  await page.screenshot({ path: 'verify/final-newjazz-t040.png' });
  console.log(JSON.stringify({ t, hud, logs: logs.slice(-3) }, null, 2));
  await browser.close();
})();
