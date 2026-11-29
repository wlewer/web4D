const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto('http://127.0.0.1:5180/real4dgs', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(4000);
  const txt = await page.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').slice(0, 260));
  await page.screenshot({ path: 'verify/assets-page.png' });
  console.log(JSON.stringify({ txt }, null, 2));
  await browser.close();
})();
