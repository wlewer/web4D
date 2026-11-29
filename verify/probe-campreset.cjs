const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
  for (const m of ['hqfull', 'hq', 'cat', 'timetalk', 'rocket']) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto(`http://127.0.0.1:5180/engine/?model=${m}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(16000);
    await page.screenshot({ path: `verify/cam-${m}.png` });
    await page.close();
    console.log('shot', m);
  }
  await browser.close();
})();
