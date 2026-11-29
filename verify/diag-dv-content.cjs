// 诊断：原厂播放器正确的直达 URL（content= 参数）。
const { chromium } = require('playwright');
(async () => {
  const urls = [
    'http://127.0.0.1:5180/dv/viewer/?showdemo=4dv&content=wedding&nowheel&lang=en&autostart=1',
    'http://127.0.0.1:5180/dv/viewer/wedding?showdemo=4dv&content=wedding&nowheel&lang=en&autostart=1',
  ];
  const browser = await chromium.launch({ headless: false, channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
  const out = [];
  for (let i = 0; i < urls.length; i++) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const reqs = [];
    page.on('request', (r) => { const u = r.url(); if (/\.c\.ply|api\/v1\/viewer|\.4dv/.test(u)) reqs.push(u.slice(-90)); });
    await page.goto(urls[i], { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForTimeout(16000);
    const dom = await page.evaluate(() => ({
      text: document.body.innerText.slice(0, 300),
      canvases: document.querySelectorAll('canvas').length,
    }));
    const shot = `verify/diag-dv-content-${i}.png`;
    await page.screenshot({ path: shot });
    out.push({ url: urls[i], reqs: reqs.slice(0, 8), dom, shot });
    await page.close();
  }
  console.log(JSON.stringify(out, null, 2));
  await browser.close();
})();
