const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--enable-unsafe-webgpu','--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errs = [];
  page.on('console', (m) => { if (m.type()==='error') errs.push(m.text().slice(0,120)); });
  await page.goto('http://127.0.0.1:5180/engine/?model=hq', { waitUntil: 'domcontentloaded', timeout: 60000 });
  let t = 0;
  for (let i = 0; i < 50; i++) { await page.waitForTimeout(500); t = Number(await page.evaluate(() => document.getElementById('timeValue')?.textContent)) || 0; if (Math.abs(t-0.40)<0.02) break; }
  const hud = await page.evaluate(() => ({ fps: document.getElementById('fps')?.textContent, points: document.getElementById('pointCount')?.textContent, sh: document.getElementById('shDeg')?.textContent }));
  await page.screenshot({ path: 'verify/FINAL-hq-t040.png' });
  console.log(JSON.stringify({ t, hud, errs: errs.slice(0,3) }, null, 2));
  await browser.close();
})();
