const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
  const out = {};
  for (const [name, url] of [
    ['5180', 'http://127.0.0.1:5180/viewer/wedding?nowheel&lang=en&showdemo=4dv&autostart=1'],
    ['3002', 'http://127.0.0.1:3002/viewer/wedding?nowheel&lang=en&showdemo=4dv&autostart=1'],
  ]) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const logs = [];
    page.on('console', (m) => logs.push(m.type()[0] + ':' + m.text().slice(0, 150)));
    page.on('pageerror', (e) => logs.push('P:' + String(e).slice(0, 150)));
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForTimeout(20000);
    out[name] = logs.slice(-25);
    await page.close();
  }
  console.log(JSON.stringify(out, null, 2));
  await browser.close();
})();
