const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--enable-unsafe-webgpu','--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const logs=[]; page.on('console', m=>logs.push(m.text()));
  await page.goto('http://127.0.0.1:5180/wall', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(3500);
  await page.locator('main section button').first().click();
  await page.waitForTimeout(12000);
  const spam = logs.filter(t=>/Set animation time to |TimeCalculator\] Time set to/.test(t)).length;
  const hud = await page.evaluate(() => { const f=document.querySelector('iframe[title$="渲染"]'); try { const d=f.contentDocument; return { pts:d.getElementById('pointCount')?.textContent, sh:d.getElementById('shDeg')?.textContent }; } catch { return null; } });
  console.log(JSON.stringify({ spamLogs: spam, hud }, null, 2));
  await browser.close();
})();
