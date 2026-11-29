const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--enable-unsafe-webgpu','--ignore-gpu-blocklist','--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto('http://127.0.0.1:5180/player', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(2000);
  const btn = page.locator('button', { hasText: '自研 4DGS 引擎' }).first();
  if (await btn.count()) await btn.click({ timeout: 8000 }).catch(()=>{});
  await page.waitForTimeout(2500);
  const opts = await page.evaluate(() => {
    const s = document.querySelector('select[aria-label="4DGS 资产"]');
    if (!s) return { found: false };
    const groups = [...s.querySelectorAll('optgroup')].map(g => ({ label: g.label, items: [...g.querySelectorAll('option')].map(o => o.textContent) }));
    return { found: true, total: s.options.length, groups };
  });
  await page.screenshot({ path: 'verify/player-lib-group.png' });
  console.log(JSON.stringify(opts, null, 2));
  await browser.close();
})();
