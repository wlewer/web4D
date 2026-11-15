const { chromium } = require('C:/Users/boston/.workbuddy/binaries/node/workspace/node_modules/playwright');

(async () => {
  const browser = await chromium.launch({
    headless: false,
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist']
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const logs = [];
  page.on('console', m => logs.push(m.type() + ': ' + m.text()));
  page.on('pageerror', e => logs.push('pageerror: ' + String(e)));
  page.on('requestfailed', r => logs.push('reqfail: ' + r.url() + ' ' + (r.failure()?.errorText || '')));
  await page.goto('http://127.0.0.1:3000/demo/simple/index.html', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(6000);
  const state = await page.evaluate(() => ({
    app: !!window.gaussianApp,
    models: window.gaussianApp?.getModels?.(),
    noWebGPU: document.getElementById('noWebGPU') ? !document.getElementById('noWebGPU').classList.contains('hidden') : null,
    canvas: !!document.querySelector('canvas'),
    fps: document.getElementById('fps')?.textContent,
    points: document.getElementById('pointCount')?.textContent
  }));
  console.log('=== STATE ===');
  console.log(JSON.stringify(state, null, 2));
  console.log('=== LOGS (last 50) ===');
  console.log(logs.slice(-50).join('\n'));
  await page.screenshot({ path: 'D:/HBuilderProjects/web4D/verify/viewer-init.png' });
  await browser.close();
})();
