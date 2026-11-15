const { chromium } = require('C:/Users/boston/.workbuddy/binaries/node/workspace/node_modules/playwright');

(async () => {
  const browser = await chromium.launch({
    headless: false,
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist']
  });
  const page = await browser.newPage();
  page.on('console', m => console.log('[console]', m.type(), m.text()));
  page.on('pageerror', e => console.log('[pageerror]', String(e)));
  await page.goto('http://127.0.0.1:8765/webgpu-probe.html', { waitUntil: 'domcontentloaded' });
  try {
    await page.waitForFunction(() => window.__probeDone === true, { timeout: 45000 });
    const r = await page.evaluate(() => window.__probeResult);
    console.log('=== PROBE RESULT ===');
    console.log(JSON.stringify(r, null, 2));
  } catch (e) {
    console.log('PROBE TIMEOUT/ERR', String(e));
  }
  await page.screenshot({ path: 'D:/HBuilderProjects/web4D/verify/webgpu-probe.png' });
  await browser.close();
})();
