const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--enable-unsafe-webgpu','--ignore-gpu-blocklist','--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto('http://127.0.0.1:5180/engine/assets-lab.html#wall', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(6000);
  const info = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('#wallGrid .wall-card')];
    const names = cards.map(c => c.querySelector('.wn')?.textContent || '');
    const g = document.getElementById('wallGrid');
    const rail = document.querySelector('.wall-rail-list');
    return {
      cards: cards.length,
      internal: names.filter(n => /原生 4D|容器单文件|程序化合成/.test(n)),
      first: names.slice(0, 14),
      scrollbar: getComputedStyle(g).scrollbarWidth, railScrollbar: rail ? getComputedStyle(rail).scrollbarWidth : null,
    };
  });
  // 打开 rocket 看 hero 是否已无独立原声按钮
  await page.locator('#wallGrid .wall-card', { hasText: 'rocket' }).first().click().catch(()=>{});
  await page.waitForTimeout(9000);
  const hero = await page.evaluate(() => {
    const card = document.getElementById('wallCard');
    const btns = [...card.querySelectorAll('button')].map(b => b.textContent.trim());
    const frame = document.getElementById('wallFrame');
    return { text: card.innerText.replace(/\s+/g, ' ').slice(0, 260), buttons: btns, src: frame?.getAttribute('src')?.slice(0, 120) };
  });
  await page.screenshot({ path: 'verify/wall-clean.png' });
  console.log(JSON.stringify({ info, hero }, null, 2));
  await browser.close();
})();
