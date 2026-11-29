const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--enable-unsafe-webgpu','--ignore-gpu-blocklist'] });
  const out = [];
  for (const m of ['hq', 'hqfull', 'cat', 'timetalk', 'rocket']) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errs = [];
    page.on('console', (e) => { if (e.type()==='error' && !/WebSocket|ERR_CONNECTION_REFUSED/.test(e.text())) errs.push(e.text().slice(0,100)); });
    await page.goto(`http://127.0.0.1:5180/engine/?model=${m}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    let t = 0;
    for (let i = 0; i < 50; i++) { await page.waitForTimeout(400); t = Number(await page.evaluate(() => document.getElementById('timeValue')?.textContent)) || 0; if (Math.abs(t-0.40)<0.02) break; }
    const hud = await page.evaluate(() => ({ fps: document.getElementById('fps')?.textContent, pts: document.getElementById('pointCount')?.textContent, sh: document.getElementById('shDeg')?.textContent, name: document.getElementById('assetName')?.textContent }));
    await page.screenshot({ path: `verify/real5-${m}.png` });
    out.push({ m, t: Number(t.toFixed(3)), ...hud, errs: errs.slice(0,2) });
    await page.close();
  }
  console.log(JSON.stringify(out, null, 2));
  await browser.close();
})();
