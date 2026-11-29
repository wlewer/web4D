const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--enable-unsafe-webgpu','--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errs = [];
  page.on('console', (m) => { if (m.type()==='error') errs.push(m.text().slice(0,120)); });
  await page.goto('http://127.0.0.1:5180/engine/?asset=/engine/models/real4dgs-newjazz-hq.onnx&duration=30&orbit=0&name=new_jazz&count=800000%20%E7%82%B9%20%C2%B7%20deg2%20SH', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(14000);
  const hud = await page.evaluate(() => ({ points: document.getElementById('pointCount')?.textContent, sh: document.getElementById('shDeg')?.textContent, name: document.getElementById('assetName')?.textContent, count: document.getElementById('assetCount')?.textContent }));
  await page.screenshot({ path: 'verify/playurl-newjazz.png' });
  console.log(JSON.stringify({ hud, errs: errs.slice(0,3) }, null, 2));
  await browser.close();
})();
