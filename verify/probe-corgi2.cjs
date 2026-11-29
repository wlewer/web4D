const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--enable-unsafe-webgpu','--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const u = 'http://127.0.0.1:5180/engine/?asset=/engine/models/real4dgs-corgi-hq.onnx&duration=8&orbit=0&name=corgi&cam=0.089,0.068,0.909&sh=' + encodeURIComponent('deg2 · 8 系数 · 非零 100% · WASM 校准') + '&count=' + encodeURIComponent('800,000 点 · deg2 SH');
  await page.goto(u, { waitUntil: 'domcontentloaded', timeout: 60000 });
  let t=0; for (let i=0;i<50;i++){ await page.waitForTimeout(400); t=Number(await page.evaluate(()=>document.getElementById('timeValue')?.textContent))||0; if (Math.abs(t-0.40)<0.02) break; }
  const hud = await page.evaluate(() => ({ pts: document.getElementById('pointCount')?.textContent, sh: document.getElementById('shDeg')?.textContent, assetSh: document.getElementById('assetSh')?.textContent, fps: document.getElementById('fps')?.textContent }));
  await page.screenshot({ path: 'verify/real-corgi-cam.png' });
  console.log(JSON.stringify({ t:Number(t.toFixed(3)), hud }, null, 2));
  await browser.close();
})();
