const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--enable-unsafe-webgpu','--ignore-gpu-blocklist'] });
  const out = {};
  const cases = [
    ['dance', 'http://127.0.0.1:5180/engine/?asset=/engine/models/real4dgs-dancecolor-hq.onnx&duration=6.646&orbit=0&name=dance_color&count=549063%20%E7%82%B9%20%C2%B7%20deg3%20SH&sh=' + encodeURIComponent('deg3 · 15 系数 · 非零 100%')],
    ['hq-fov50', 'http://127.0.0.1:5180/engine/?model=hq'],
  ];
  for (const [name, url] of cases) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errs = [];
    page.on('console', (e) => { if (e.type()==='error' && !/WebSocket|ERR_CONNECTION_REFUSED/.test(e.text())) errs.push(e.text().slice(0,90)); });
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    let t=0; for (let i=0;i<60;i++){ await page.waitForTimeout(400); t=Number(await page.evaluate(()=>document.getElementById('timeValue')?.textContent))||0; if (Math.abs(t-0.40)<0.02) break; }
    const hud = await page.evaluate(() => ({ fps: document.getElementById('fps')?.textContent, pts: document.getElementById('pointCount')?.textContent, sh: document.getElementById('shDeg')?.textContent, assetSh: document.getElementById('assetSh')?.textContent }));
    await page.screenshot({ path: `verify/final-${name}.png` });
    out[name] = { t: Number(t.toFixed(3)), hud, errs: errs.slice(0,2) };
    await page.close();
  }
  console.log(JSON.stringify(out, null, 2));
  await browser.close();
})();
