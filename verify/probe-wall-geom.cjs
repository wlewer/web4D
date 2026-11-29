const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto('http://127.0.0.1:5180/engine/assets-lab.html#wall', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(5000);
  const geo = await page.evaluate(() => {
    const c = document.querySelector('#wallGrid .wall-card');
    if (!c) return null;
    const img = c.querySelector('img');
    const wb = c.querySelector('.wb');
    const r = (el) => el ? { t: Math.round(el.getBoundingClientRect().top), h: Math.round(el.getBoundingClientRect().height), w: Math.round(el.getBoundingClientRect().width) } : null;
    return { card: r(c), img: r(img), wb: r(wb), wn: c.querySelector('.wn')?.textContent, chips: [...c.querySelectorAll('.chip')].map(x => x.textContent) };
  });
  await page.locator('#wallGrid').screenshot({ path: 'verify/wall-grid-top.png' }).catch(()=>{});
  console.log(JSON.stringify(geo, null, 2));
  await browser.close();
})();
