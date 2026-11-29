const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--enable-unsafe-webgpu','--ignore-gpu-blocklist','--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('crash', () => console.log('PAGE CRASH'));
  await page.goto('http://127.0.0.1:5180/engine/assets-lab.html#wall', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(6000);
  const info = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('#wallGrid .wall-card')];
    const names = cards.map(c => c.querySelector('.wn')?.textContent || '');
    const g = document.getElementById('wallGrid');
    const rail = document.querySelector('.wall-rail-list');
    return { cards: cards.length, internal: names.filter(n => /原生 4D|容器单文件|程序化合成/.test(n)), first: names.slice(0, 14),
      scrollbar: getComputedStyle(g).scrollbarWidth, railScrollbar: rail ? getComputedStyle(rail).scrollbarWidth : null };
  });
  await page.screenshot({ path: 'verify/wall-clean.png' });
  console.log(JSON.stringify(info, null, 2));
  await browser.close();
})();
