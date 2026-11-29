/** 最终清洁度检查：两个本地播放器是否还有 console error / 404 */
const { chromium } = require('C:/Users/boston/.workbuddy/binaries/node/workspace/node_modules/playwright');

const TARGETS = [
  { name: '4DV', url: 'http://127.0.0.1:5180/dv/viewer/wedding?nowheel&lang=en&showdemo=4dv',
    interact: true },
  { name: 'Gracia', url: 'http://127.0.0.1:5180/gracia/', interact: false },
  { name: '自有渲染器(真实资产)', url: 'http://127.0.0.1:5180/engine/?model=real', interact: false },
  { name: '自有渲染器(严格时间窗)', url: 'http://127.0.0.1:5180/engine/?model=strict', interact: false },
];

(async () => {
  const browser = await chromium.launch({
    headless: false, channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist',
           '--autoplay-policy=no-user-gesture-required'],
  });
  for (const t of TARGETS) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errs = [], r404 = [];
    page.on('console', m => { if (m.type() === 'error') errs.push(m.text().slice(0, 220)); });
    page.on('pageerror', e => errs.push('pageerror: ' + String(e).slice(0, 220)));
    page.on('response', r => { if (r.status() === 404) r404.push(r.url()); });
    await page.goto(t.url, { waitUntil: 'domcontentloaded', timeout: 90000 });
    // 真实资产 ONNX 达 51 MB，给足加载时间
    await page.waitForTimeout(t.name.startsWith('自有') ? 16000 : 9000);
    if (t.name === '4DV') {
      // 必须点进交互模式，否则测的只是 2D 预览视频层（上一轮假绿来源）
      const btn = page.locator('text=Interact').first();
      if (await btn.count()) await btn.click({ timeout: 15000 }).catch(() => {});
      await page.waitForTimeout(14000);
    } else if (t.name === 'Gracia') {
      await page.mouse.click(640, 400);
      await page.waitForTimeout(6000);
    }
    const ok = await page.evaluate(() => document.querySelectorAll('canvas').length);
    console.log(`[${t.name}] canvas=${ok} consoleErrors=${errs.length} 404=${r404.length}`);
    errs.forEach(e => console.log('   ERR ', e));
    r404.forEach(u => console.log('   404 ', u.slice(0, 160)));
    await page.close();
  }
  await browser.close();
})().catch(e => { console.error('FATAL', e); process.exit(1); });
