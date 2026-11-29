const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--enable-unsafe-webgpu','--ignore-gpu-blocklist'] });
  const cases = {
    dance: 'http://127.0.0.1:5180/engine/?asset=/engine/models/real4dgs-dance-hq.onnx&duration=92.56&orbit=0&name=dance&count=800000%20%E7%82%B9&sh=' + encodeURIComponent('deg2 · 8 系数 · 非零 100%'),
    jazz: 'http://127.0.0.1:5180/engine/?asset=/engine/models/real4dgs-jazz-hq.onnx&duration=53.42&orbit=0&name=jazz&count=800000%20%E7%82%B9&sh=' + encodeURIComponent('deg2 · 8 系数 · 非零 100%'),
  };
  const out = {};
  for (const [name, url] of Object.entries(cases)) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    let t=0; for (let i=0;i<60;i++){ await page.waitForTimeout(400); t=Number(await page.evaluate(()=>document.getElementById('timeValue')?.textContent))||0; if (Math.abs(t-0.40)<0.02) break; }
    const hud = await page.evaluate(() => ({ fps: document.getElementById('fps')?.textContent, pts: document.getElementById('pointCount')?.textContent, sh: document.getElementById('shDeg')?.textContent }));
    await page.screenshot({ path: `verify/final-${name}.png` });
    out[name] = { t:Number(t.toFixed(3)), ...hud };
    await page.close();
  }
  console.log(JSON.stringify(out, null, 2));
  await browser.close();
})();
