const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--enable-unsafe-webgpu','--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto('http://127.0.0.1:5180/engine/assets-lab.html#wall', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(6000);
  const names = await page.evaluate(() => [...document.querySelectorAll('#wallGrid .wn')].slice(0,18).map(n=>n.textContent));
  await page.locator('#wallGrid .wall-card', { hasText: 'Hellwarrior' }).first().click().catch(()=>{});
  await page.waitForTimeout(20000);
  const hero = await page.evaluate(() => {
    const f=document.getElementById('wallFrame'); const c=document.getElementById('wallCard');
    return { src: f?.getAttribute('src')?.slice(0,120), text: c?.innerText.replace(/\s+/g,' ').slice(0,200) };
  });
  await page.screenshot({ path: 'verify/wall-visionary.png' });
  console.log(JSON.stringify({ names, hero }, null, 2));
  await browser.close();
})();
