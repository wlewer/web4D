const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--enable-unsafe-webgpu','--ignore-gpu-blocklist'] });
  const out = [];
  for (const [tag, target] of [['early', 0.12], ['late', 0.85]]) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto('http://127.0.0.1:5180/engine/?model=timtalk', { waitUntil: 'domcontentloaded', timeout: 90000 });
    for (let i=0;i<100;i++){ await page.waitForTimeout(500); const s=await page.evaluate(()=>document.getElementById('statusLine')?.textContent||''); if (s.includes('就绪')) break; }
    await page.evaluate(() => { const b=document.getElementById('playBtn'); if (b.textContent.includes('暂停')) b.click(); });
    await page.evaluate((target) => { const s=document.getElementById('timeSlider'); s.value=String(target); s.dispatchEvent(new Event('input',{bubbles:true})); }, target);
    await page.waitForTimeout(2500);
    const hud = await page.evaluate(() => ({ tv: document.getElementById('timeValue')?.textContent, pts: document.getElementById('pointCount')?.textContent, sh: document.getElementById('shDeg')?.textContent, fps: document.getElementById('fps')?.textContent }));
    await page.screenshot({ path: `verify/timtalk-merged-${tag}.png` });
    out.push({ tag, ...hud });
    await page.close();
  }
  console.log(JSON.stringify(out, null, 2));
  await browser.close();
})();
