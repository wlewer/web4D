const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
  const out = {};

  // 1) 原厂内嵌路径（修好的 /viewer 别名）
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const reqs = [];
    page.on('request', (r) => { if (/\.c\.ply/.test(r.url())) reqs.push(r.url().replace('http://127.0.0.1:5180','')); });
    await page.goto('http://127.0.0.1:5180/viewer/wedding?nowheel&lang=en&showdemo=4dv&autostart=1', { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForTimeout(22000);
    const dom = await page.evaluate(() => ({ text: document.body.innerText.replace(/\s+/g,' ').slice(0,80) }));
    out.dv = { plyRequests: reqs.length, first: reqs[0] || null, text: dom.text };
    await page.screenshot({ path: 'verify/final-dv-viewer.png' });
    await page.close();
  }

  // 2) 自研引擎全量档 + HUD 自检
  for (const model of ['hq', 'hqfull']) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const logs = [];
    page.on('console', (m) => { const t = m.text(); if (/SH degree|DynamicPointCloud/.test(t)) logs.push(t.slice(0,120)); });
    await page.goto(`http://127.0.0.1:5180/engine/?model=${model}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(20000);
    const hud = await page.evaluate(() => ({
      fps: document.getElementById('fps')?.textContent,
      points: document.getElementById('pointCount')?.textContent,
      shDeg: document.getElementById('shDeg')?.textContent,
      assetSh: document.getElementById('assetSh')?.textContent,
      assetCount: document.getElementById('assetCount')?.textContent,
    }));
    await page.screenshot({ path: `verify/final-engine-${model}.png` });
    out[model] = { hud, logs: logs.slice(-3) };
    await page.close();
  }

  console.log(JSON.stringify(out, null, 2));
  await browser.close();
})();
