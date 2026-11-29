const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errs=[]; page.on('console', m=>{ if(m.type()==='error' && !/WebSocket|ERR_CONNECTION_REFUSED/.test(m.text())) errs.push(m.text().slice(0,120)); });
  const out = {};
  for (const [name, path] of [['dashboard','/'],['wall','/wall'],['real4dgs','/real4dgs']]) {
    await page.goto('http://127.0.0.1:5180'+path, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForTimeout(2500);
    out[name] = await page.evaluate(() => ({ h1: document.querySelector('h1')?.textContent, cards: document.querySelectorAll('main section button').length }));
  }
  await page.screenshot({ path: 'verify/ui-notice.png' });
  console.log(JSON.stringify({ out, errs: errs.slice(0,3) }, null, 2));
  await browser.close();
})();
