const { chromium } = require('playwright');
const URL = 'http://127.0.0.1:5180/dv/viewer/rocket?nowheel&lang=en&showdemo=4dv&autostart=1';

(async () => {
  const browser = await chromium.launch({
    headless: true, channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--use-gl=angle', '--use-angle=swiftshader'],
  });
  const page = await browser.newContext({ viewport: { width: 1440, height: 900 } }).then(c => c.newPage());
  await page.goto(URL, { waitUntil: 'load' });

  let clickedAt = -1;
  for (let i = 0; i < 90; i++) { // 90 * 1s = 90s max
    const found = await page.evaluate(() => {
      const nodes = document.querySelectorAll('button,[role="button"],div,a,span');
      for (const el of nodes) {
        const t = (el.textContent || '').trim().toLowerCase();
        if (t.indexOf('interact') >= 0 && t.length <= 20 && el.offsetParent !== null) return true;
      }
      return false;
    });
    if (found) { clickedAt = i; break; }
    await page.waitForTimeout(1000);
  }
  // give it a moment to enter 3DGS after click
  await page.waitForTimeout(4000);
  const stillThere = await page.evaluate(() => {
    const nodes = document.querySelectorAll('button,[role="button"],div,a,span');
    for (const el of nodes) {
      const t = (el.textContent || '').trim().toLowerCase();
      if (t.indexOf('interact') >= 0 && t.length <= 20 && el.offsetParent !== null) return true;
    }
    return false;
  });
  await page.screenshot({ path: 'verify/autostart-rocket.png' });
  console.log('INTERACT_FOUND_AT_SEC=' + clickedAt);
  console.log('INTERACT_STILL_PRESENT_AFTER=' + stillThere);
  await browser.close();
})().catch(e => { console.error('FAIL', e); process.exit(2); });
