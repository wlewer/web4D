const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const logs = [], workers = [];
  page.on('worker', (w) => workers.push(w.url().slice(0, 50)));
  page.on('console', (m) => logs.push(m.text().slice(0, 110)));
  await page.goto('http://127.0.0.1:5180/viewer/wedding?nowheel&lang=en&showdemo=4dv&autostart=1', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(40000);
  const st = await page.evaluate(() => ({ text: document.body.innerText.replace(/\s+/g,' ').slice(0,60), isolated: self.crossOriginIsolated }));
  console.log(JSON.stringify({ workers, isolated: st.isolated, text: st.text, tail: logs.slice(-12) }, null, 2));
  await browser.close();
})();
