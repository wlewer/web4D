const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--enable-unsafe-webgpu','--ignore-gpu-blocklist'] });
  const out = {};
  for (const m of ['timtalk','rocket']) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto(`http://127.0.0.1:5180/engine/?model=${m}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
    for (let i=0;i<100;i++){ await page.waitForTimeout(500); const s=await page.evaluate(()=>document.getElementById('statusLine')?.textContent||''); if (s.includes('就绪')) break; }
    await page.waitForTimeout(3000);
    const hud = await page.evaluate(() => ({ pts: document.getElementById('pointCount')?.textContent, fps: document.getElementById('fps')?.textContent, sh: document.getElementById('shDeg')?.textContent }));
    await page.screenshot({ path: `verify/reverted-${m}.png` });
    out[m] = hud;
    await page.close();
  }
  console.log(JSON.stringify(out));
  await browser.close();
})();
