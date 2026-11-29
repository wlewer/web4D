const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--enable-unsafe-webgpu','--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto('http://127.0.0.1:5180/engine/?model=timetalk', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(6000);
  const r = await page.evaluate(() => {
    const A = globalThis.__ASSETS || {};
    const keys = Object.keys(A);
    const info = keys.map((k) => ({ k, cps: [...k].map((c) => c.codePointAt(0)), has: !!A[k] }));
    return { keys: info, direct: !!A['timetalk'], keysOfT: keys.filter((k) => k.includes('tim')) };
  });
  console.log(JSON.stringify(r, null, 2));
  await browser.close();
})();
