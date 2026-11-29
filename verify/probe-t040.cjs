const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--enable-unsafe-webgpu','--ignore-gpu-blocklist'] });
  for (const m of ['hq', 'hqfull']) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto(`http://127.0.0.1:5180/engine/?model=${m}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    let t = 0;
    for (let i = 0; i < 40; i++) {
      await page.waitForTimeout(500);
      t = Number(await page.evaluate(() => document.getElementById('timeValue')?.textContent)) || 0;
      if (Math.abs(t - 0.40) < 0.02) break;
    }
    // 用宿主协议式暂停不必要；直接连拍两张取更接近的
    await page.screenshot({ path: `verify/t040-${m}.png` });
    console.log(m, 't=', t);
    await page.close();
  }
  await browser.close();
})();
