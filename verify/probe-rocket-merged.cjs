const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--enable-unsafe-webgpu','--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto('http://127.0.0.1:5180/engine/?model=rocket', { waitUntil: 'domcontentloaded', timeout: 90000 });
  for (let i=0;i<100;i++){ await page.waitForTimeout(500); const s=await page.evaluate(()=>document.getElementById('statusLine')?.textContent||''); if (s.includes('就绪')) break; }
  await page.evaluate(() => { const b=document.getElementById('playBtn'); if (b.textContent.includes('暂停')) b.click(); });
  await page.evaluate(() => { const s=document.getElementById('timeSlider'); s.value='0.4'; s.dispatchEvent(new Event('input',{bubbles:true})); });
  await page.waitForTimeout(2500);
  const hud = await page.evaluate(() => ({ tv:document.getElementById('timeValue')?.textContent, pts:document.getElementById('pointCount')?.textContent, fps:document.getElementById('fps')?.textContent }));
  await page.screenshot({ path: 'verify/rocket-merged.png' });
  console.log(JSON.stringify(hud));
  await browser.close();
})();
