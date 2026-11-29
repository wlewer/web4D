const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--enable-unsafe-webgpu','--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto('http://127.0.0.1:5180/wall', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(4500);
  await page.locator('main section button').first().click();
  await page.waitForTimeout(3000);
  const before = await page.evaluate(() => document.querySelector('iframe[title$="渲染"]')?.getAttribute('src')?.slice(0,80));
  const rail = page.locator('div.fixed aside button');
  const n = await rail.count();
  await rail.nth(1).click();
  await page.waitForTimeout(3000);
  const after = await page.evaluate(() => ({ src: document.querySelector('iframe[title$="渲染"]')?.getAttribute('src')?.slice(0,80), title: document.querySelector('div.fixed header .truncate')?.textContent }));
  console.log(JSON.stringify({ railCount: n, before, after }, null, 2));
  await browser.close();
})();
