const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto('http://127.0.0.1:5180/engine/assets-lab.html#wall', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(6000);
  const chips = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('#wallGrid .wall-card')];
    const sample = cards.slice(0, 2).concat(cards.slice(12, 14)); // 前两张真4DGS + 内部/GLB 各一
    return sample.map(c => ({ name: c.querySelector('.wn')?.textContent, chips: [...c.querySelectorAll('.chip')].map(x => x.textContent) }));
  });
  await page.screenshot({ path: 'verify/wall-chips-grid.png' });
  console.log(JSON.stringify(chips, null, 2));
  await browser.close();
})();
