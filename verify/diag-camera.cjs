const { chromium } = require('C:/Users/boston/.workbuddy/binaries/node/workspace/node_modules/playwright');

(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1360, height: 860 } });
  await page.goto('http://127.0.0.1:5180/engine/', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => document.getElementById('statusLine')?.textContent.includes('就绪'), { timeout: 90000 });
  await page.evaluate(() => document.getElementById('playBtn')?.click()); // 暂停
  await page.waitForTimeout(500);

  const before = await page.evaluate(() => {
    const cm = window.gaussianApp.getCameraManager();
    return { pos: Array.from(cm.getCameraPosition() || []), center: Array.from(cm.getOrbitCenter() || []), debug: cm.getDebugInfo?.() };
  });
  console.log('BEFORE', JSON.stringify(before));
  await page.screenshot({ path: 'D:/HBuilderProjects/web4D/verify/diag-cam-before.png' });

  const after = await page.evaluate(() => {
    const cm = window.gaussianApp.getCameraManager();
    cm.setCameraPosition([0, 1.2, 4.2]);
    return { pos: Array.from(cm.getCameraPosition() || []) };
  });
  console.log('AFTER', JSON.stringify(after));
  await page.waitForTimeout(1000);
  const later = await page.evaluate(() => {
    const cm = window.gaussianApp.getCameraManager();
    return { pos: Array.from(cm.getCameraPosition() || []) };
  });
  console.log('LATER(1s)', JSON.stringify(later));
  await page.screenshot({ path: 'D:/HBuilderProjects/web4D/verify/diag-cam-after.png' });
  await browser.close();
})();
