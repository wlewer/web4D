/** 验证商店「秋千 The Swing」mint 在本地播放器里画面真的可见（headed Chrome 有 WebGL）。 */
const { chromium } = require('C:/Users/boston/.workbuddy/binaries/node/workspace/node_modules/playwright');
const fs = require('fs');
const OUT = 'D:/HBuilderProjects/web4D/verify/out/gracia-store/pick-three';
fs.mkdirSync(OUT, { recursive: true });

(async () => {
  const browser = await chromium.launch({
    headless: false, channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errs = [];
  page.on('pageerror', e => errs.push(String(e).slice(0, 200)));
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text().slice(0, 200)); });

  // 直接用作品墙深链，等同用户点击路径
  await page.goto('http://127.0.0.1:5180/gracia/?mint=the-swing', { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForTimeout(16000);
  await page.mouse.click(640, 400);
  await page.waitForTimeout(3000);
  await page.screenshot({ path: `${OUT}/swing-visible.png` });

  const state = await page.evaluate(() => ({
    dbg: typeof window.__graciaDebug === 'function' ? window.__graciaDebug() : null,
    title: document.querySelector('#srcToggle')?.textContent || '',
  }));
  const report = { url: page.url(), state, errors: errs.slice(-8) };
  fs.writeFileSync(`${OUT}/swing-visible.json`, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  await browser.close();
})().catch(e => { console.error('FATAL', e); process.exit(1); });
