const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--enable-unsafe-webgpu','--ignore-gpu-blocklist','--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto('http://127.0.0.1:5180/wall', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(4500);
  await page.locator('main section button').first().click().catch(()=>{});
  await page.waitForTimeout(24000);
  const hud1 = await page.evaluate(() => { const f=document.querySelector('iframe[title$="渲染"]'); try { const d=f.contentDocument; return { pts:d.getElementById('pointCount')?.textContent, sh:d.getElementById('shDeg')?.textContent }; } catch { return null; } });
  await page.screenshot({ path: 'verify/wall-modal-rendered.png' });
  // rail 切到第二张
  await page.locator('aside button').nth(1).click().catch(()=>{});
  await page.waitForTimeout(2500);
  const title2 = await page.evaluate(() => document.querySelector('header .truncate')?.textContent);
  console.log(JSON.stringify({ hud1, title2 }, null, 2));
  await browser.close();
})();
