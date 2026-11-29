const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto('http://127.0.0.1:5180/engine/assets-lab.html#wall', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(5000);
  const glb = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('#wallGrid .wall-card')];
    const c = cards.find(x => x.querySelector('.chip')?.textContent.includes('网格'));
    return c ? { name: c.querySelector('.wn')?.textContent, chips: [...c.querySelectorAll('.chip')].map(x => x.textContent) } : null;
  });
  await page.close();
  const p2 = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await p2.goto('http://127.0.0.1:5180/player', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await p2.waitForTimeout(3500);
  const player = await p2.evaluate(() => {
    const iframe = document.querySelector('iframe[title="4DGS 高斯渲染源"]');
    const act = [...document.querySelectorAll('button')].find(b => b.className.includes('active') || b.getAttribute('aria-pressed') === 'true');
    return { gsIframe: !!iframe, src: iframe?.getAttribute('src')?.slice(0, 90) || null, activeText: act?.textContent?.trim().slice(0, 30) || null };
  });
  await p2.screenshot({ path: 'verify/player-default-gs.png' });
  console.log(JSON.stringify({ glb, player }, null, 2));
  await browser.close();
})();
