const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errs = [], workers = [];
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') {
    const l = m.location() || {};
    errs.push({ text: m.text().slice(0, 160), url: (l.url || '').slice(0, 120), line: l.lineNumber });
  }});
  page.on('worker', (w) => workers.push(w.url().slice(0, 100)));
  page.on('requestfailed', (r) => errs.push({ text: 'REQFAIL ' + (r.failure() || {}).errorText, url: r.url().slice(0, 100) }));
  await page.goto('http://127.0.0.1:5180/dv/viewer/wedding?showdemo=4dv&nowheel&lang=en', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(15000);
  console.log(JSON.stringify({ errs: errs.slice(0, 12), workers }, null, 2));
  await browser.close();
})();
