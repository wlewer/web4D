const { chromium } = require('playwright');
const HOST = 'http://127.0.0.1:5180/player';

(async () => {
  const browser = await chromium.launch({
    headless: true, channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--use-gl=angle', '--use-angle=swiftshader'],
  });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(HOST, { waitUntil: 'networkidle' });
  await page.waitForSelector('button');
  await page.waitForTimeout(2000);

  // 列出所有渲染源按钮
  const labels = await page.$$eval('button', els => els.map(e => e.textContent.trim()).filter(t => /真实|4DGS|矩阵|素材|程序/.test(t)));
  const rocketBtn = await page.$('button:has-text("4DV 火箭（真实）")');
  const rocketFrame = await page.$('iframe[src*="viewer/rocket"]');

  console.log('ALL_SOURCE_BUTTONS=' + JSON.stringify(labels));
  console.log('ROCKET_BUTTON_PRESENT=' + !!rocketBtn);
  console.log('ROCKET_IFRAME_PRESENT=' + !!rocketFrame);
  console.log('NEGATIVE_PASS=' + (!rocketBtn && !rocketFrame));
  await browser.close();
})().catch(e => { console.error('FAIL', e); process.exit(2); });
