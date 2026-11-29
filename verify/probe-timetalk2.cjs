const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--enable-unsafe-webgpu','--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto('http://127.0.0.1:5180/engine/?model=timetalk', { waitUntil: 'domcontentloaded', timeout: 60000 });
  let t=0; for (let i=0;i<60;i++){ await page.waitForTimeout(400); t=Number(await page.evaluate(()=>document.getElementById('timeValue')?.textContent))||0; if (Math.abs(t-0.40)<0.02) break; }
  const hud = await page.evaluate(() => ({ pts: document.getElementById('pointCount')?.textContent, sh: document.getElementById('shDeg')?.textContent }));
  await page.screenshot({ path: 'verify/real-timetalk-default.png' });
  console.log(JSON.stringify({ t:Number(t.toFixed(3)), hud }, null, 2));
  await browser.close();
})();
