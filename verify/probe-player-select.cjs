const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--enable-unsafe-webgpu','--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto('http://127.0.0.1:5180/player', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(1500);
  const btn = page.locator('button', { hasText: '自研 4DGS 引擎' }).first();
  if (await btn.count()) await btn.click({ timeout: 8000 }).catch(()=>{});
  await page.waitForTimeout(2000);
  const sel = page.locator('select[aria-label="4DGS 资产"]').first();
  await sel.selectOption('lib:corgi', { timeout: 8000 });
  await page.waitForTimeout(2500);
  const src = await page.locator('iframe[title="4DGS 高斯渲染源"]').first().getAttribute('src').catch(()=>null);
  const label = await page.locator('select[aria-label="4DGS 资产"] option:checked').first().textContent().catch(()=>null);
  await page.screenshot({ path: 'verify/player-lib-corgi.png' });
  console.log(JSON.stringify({ src, label }, null, 2));
  await browser.close();
})();
