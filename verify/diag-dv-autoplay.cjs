const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const reqs = [];
  page.on('request', (r) => { if (/\.c\.ply/.test(r.url())) reqs.push(r.url().replace('http://127.0.0.1:5180','')); });
  await page.goto('http://127.0.0.1:5180/viewer/wedding?nowheel&lang=en&showdemo=4dv&autostart=1', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(14000);
  for (const label of ['Interact', 'View', 'Enter']) {
    const b = page.locator(`text=${label}`).first();
    if (await b.count()) { await b.click({ timeout: 5000 }).catch(()=>{}); console.log('clicked', label); break; }
  }
  await page.waitForTimeout(16000);
  console.log(JSON.stringify({ plyCount: reqs.length, first: reqs[0] || null }, null, 2));
  await page.screenshot({ path: 'verify/final-dv-autoplay.png' });
  await browser.close();
})();
