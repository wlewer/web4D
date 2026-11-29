const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--enable-unsafe-webgpu','--ignore-gpu-blocklist'] });
  for (const fix of ['none','auto','rotx180']) {
    const page = await browser.newPage({ viewport: { width: 960, height: 720 } });
    await page.goto(`http://127.0.0.1:5180/engine/?asset=/engine/models/visionary/avatar-0007_07.onnx&duration=10&orbit=0&name=avatar&embed=1&selfplay=1&fix=${fix}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await page.waitForTimeout(16000);
    await page.evaluate(() => { const s=document.getElementById('timeSlider'); if(s){ s.value='0.4'; s.dispatchEvent(new Event('input',{bubbles:true})); } });
    await page.waitForTimeout(2500);
    await page.screenshot({ path: `verify/avatar-fix-${fix}.png` });
    console.log('fix', fix);
    await page.close();
  }
  await browser.close();
})();
