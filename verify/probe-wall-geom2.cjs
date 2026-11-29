const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto('http://127.0.0.1:5180/engine/assets-lab.html#wall', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => {
    const imgs = [...document.querySelectorAll('#wallGrid img')];
    return imgs.length > 20 && imgs.every(i => i.complete);
  }, { timeout: 30000 }).catch(()=>{});
  await page.waitForTimeout(1200);
  const geo = await page.evaluate(() => {
    const c = document.querySelector('#wallGrid .wall-card');
    const r = (el) => el ? { t: Math.round(el.getBoundingClientRect().top), h: Math.round(el.getBoundingClientRect().height) } : null;
    return { card: r(c), img: r(c.querySelector('img')), wb: r(c.querySelector('.wb')), scrollH: c.scrollHeight, clientH: c.clientHeight };
  });
  await page.locator('#wallGrid').screenshot({ path: 'verify/wall-grid-top2.png' }).catch(()=>{});
  console.log(JSON.stringify(geo));
  await browser.close();
})();
