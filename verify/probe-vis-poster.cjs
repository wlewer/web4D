const { chromium } = require('playwright');
(async () => {
  const name = process.argv[2];
  if (!name) throw new Error('usage: node probe-vis-poster.cjs <slug>');
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--enable-unsafe-webgpu','--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 960, height: 720 } });
  const logs = [];
  page.on('console', (m) => { const t=m.text(); if (/candidate|SH degree|error|Failed/i.test(t)) logs.push(t.slice(0,120)); });
  await page.goto(`http://127.0.0.1:5180/engine/?asset=/engine/models/visionary/${name}.onnx&duration=10&orbit=0&name=${name}&embed=1&selfplay=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForTimeout(26000);
  const hud = await page.evaluate(() => ({ pts: document.getElementById('pointCount')?.textContent, fps: document.getElementById('fps')?.textContent }));
  await page.evaluate(() => { const s=document.getElementById('timeSlider'); if(s){ s.value='0.4'; s.dispatchEvent(new Event('input',{bubbles:true})); } });
  await page.waitForTimeout(3000);
  await page.screenshot({ path: `4dgs-viewer/public/models/visionary/${name}.png` });
  console.log(JSON.stringify({ name, hud, logs: logs.slice(-3) }));
  await browser.close();
})();
