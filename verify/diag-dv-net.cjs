const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const net = [];
  page.on('response', (r) => { const u = r.url(); if (/BXPJCIAh|viewer-4dv|api\/v1/.test(u)) net.push(r.status() + ' ' + u.replace('http://127.0.0.1:5180','').slice(0,110)); });
  page.on('response', (r) => { if (r.status() >= 400) net.push('HTTP ' + r.status() + ' ' + r.url().replace('http://127.0.0.1:5180','').slice(0,110)); });
  await page.goto('http://127.0.0.1:5180/dv/viewer/wedding?showdemo=4dv&nowheel&lang=en', { waitUntil: 'networkidle', timeout: 60000 }).catch(()=>{});
  await page.waitForTimeout(8000);
  const dom = await page.evaluate(() => ({
    videos: document.querySelectorAll('video').length,
    imgs: [...document.querySelectorAll('img')].map(i => i.src.slice(-40)).slice(0, 8),
    text: document.body.innerText.replace(/\s+/g,' ').slice(0, 200),
  }));
  console.log(JSON.stringify({ net: net.slice(0, 25), dom }, null, 2));
  await browser.close();
})();
