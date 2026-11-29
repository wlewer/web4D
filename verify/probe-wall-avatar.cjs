const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--enable-unsafe-webgpu','--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto('http://127.0.0.1:5180/engine/assets-lab.html#wall', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(6000);
  const info = await page.evaluate(() => {
    const cards=[...document.querySelectorAll('#wallGrid .wall-card')];
    const av=cards.find(c=>/Neural Avatar/.test(c.textContent||''));
    return { cards: cards.length, avatarChips: av?[...av.querySelectorAll('.chip')].map(x=>x.textContent):null };
  });
  await page.locator('#wallGrid .wall-card', { hasText: 'Neural Avatar' }).first().click().catch(()=>{});
  await page.waitForTimeout(16000);
  const hero = await page.evaluate(() => {
    const f=document.getElementById('wallFrame');
    return { src: f?.getAttribute('src')?.slice(0,180), title: document.getElementById('wallTitle')?.textContent };
  });
  await page.screenshot({ path: 'verify/wall-avatar.png' });
  console.log(JSON.stringify({ info, hero }, null, 2));
  await browser.close();
})();
