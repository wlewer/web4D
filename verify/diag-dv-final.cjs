const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const net = [];
  page.on('requestfailed', (r) => net.push('FAIL ' + (r.failure()||{}).errorText + ' ' + r.url().slice(0,120)));
  page.on('response', (r) => { const u=r.url(); if (r.status()>=400 || /\.c\.ply|settings\.json|poster|\.wasm|api\/v1/.test(u)) net.push(r.status()+' '+u.replace('http://127.0.0.1:5180','').slice(0,110)); });
  page.on('console', (m) => { if (m.type()==='error') net.push('ERR '+m.text().slice(0,140)); });
  await page.goto('http://127.0.0.1:5180/viewer/wedding?nowheel&lang=en&showdemo=4dv&autostart=1', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(25000);
  const dom = await page.evaluate(() => ({ text: document.body.innerText.replace(/\s+/g,' ').slice(0,100), workers: 0 }));
  console.log(JSON.stringify({ net: net.slice(0,25), dom }, null, 2));
  await page.screenshot({ path: 'verify/diag-final-dv.png' });
  await browser.close();
})();
