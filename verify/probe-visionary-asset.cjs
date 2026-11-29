const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--enable-unsafe-webgpu','--ignore-gpu-blocklist'] });
  const out = {};
  for (const name of ['mutant','hellwarrior','trex']) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const logs = [];
    page.on('console', (m) => { const t=m.text(); if (/gaussian candidate|SH degree|error|Failed/i.test(t)) logs.push(t.slice(0,140)); });
    const url = `http://127.0.0.1:5180/engine/?asset=/engine/models/visionary/${name}.onnx&duration=10&orbit=0&name=${name}&embed=0`;
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await page.waitForTimeout(30000);
    const hud = await page.evaluate(() => ({ pts: document.getElementById('pointCount')?.textContent, fps: document.getElementById('fps')?.textContent, sh: document.getElementById('shDeg')?.textContent, status: document.getElementById('statusLine')?.textContent?.slice(0,80) }));
    await page.screenshot({ path: `verify/visionary-${name}.png` });
    out[name] = { hud, logs: logs.slice(-4) };
    await page.close();
  }
  console.log(JSON.stringify(out, null, 2));
  await browser.close();
})();
