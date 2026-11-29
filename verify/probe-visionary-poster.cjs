const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--enable-unsafe-webgpu','--ignore-gpu-blocklist'] });
  for (const name of ['mutant','hellwarrior','trex']) {
    const page = await browser.newPage({ viewport: { width: 960, height: 720 } });
    await page.goto(`http://127.0.0.1:5180/engine/?asset=/engine/models/visionary/${name}.onnx&duration=10&orbit=0&name=${name}&embed=1&selfplay=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await page.waitForTimeout(26000);
    await page.evaluate(() => { const s=document.getElementById('timeSlider'); if(s){ s.value='0.4'; s.dispatchEvent(new Event('input',{bubbles:true})); } });
    await page.waitForTimeout(3000);
    await page.screenshot({ path: `4dgs-viewer/public/models/visionary/${name}.png` });
    console.log('poster', name);
    await page.close();
  }
  await browser.close();
})();
