/** 复现「切换日落后模型消失」：在 aim-high 上依次 隐藏地台→切日落，
 *  每步截图 + 抓 console/network + 4DGS 渲染状态。headed Chrome（有 WebGL）。 */
const { chromium } = require('C:/Users/boston/.workbuddy/binaries/node/workspace/node_modules/playwright');
const fs = require('fs');
const OUT = 'D:/HBuilderProjects/web4D/verify/out/gracia-store/pick-three';
fs.mkdirSync(OUT, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const browser = await chromium.launch({
    headless: false, channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errs = [], reqfail = [], net4xx = [];
  page.on('pageerror', e => errs.push('PAGEERR ' + String(e).slice(0, 240)));
  page.on('console', m => { if (m.type() === 'error') errs.push('CONSOLE ' + m.text().slice(0, 240)); });
  page.on('requestfailed', r => reqfail.push(`${r.failure()?.errorText} ${r.url().slice(0, 150)}`));
  page.on('response', r => { if (r.status() >= 400) net4xx.push(`${r.status()} ${r.url().slice(0, 150)}`); });

  await page.goto('http://127.0.0.1:5180/gracia/?mint=aim-high',
    { waitUntil: 'domcontentloaded', timeout: 90000 });
  await sleep(16000);
  await page.mouse.click(640, 400);
  await sleep(2500);

  const state = () => page.evaluate(() => ({
    dbg: typeof window.__graciaDebug === 'function' ? window.__graciaDebug() : null,
    pedestal: typeof window.__pedestalVisible === 'function' ? window.__pedestalVisible() : null,
    sky: document.querySelector('#skyToggle')?.textContent || '',
  }));

  const s0 = await state();
  await page.screenshot({ path: `${OUT}/sunset-0-before.png` });

  await page.click('#pedestalBtn');
  await sleep(600);
  const s1 = await state();
  await page.screenshot({ path: `${OUT}/sunset-1-nopedestal.png` });

  // 真实点击天空下拉 → 日落
  await page.click('#skyToggle');
  await sleep(300);
  await page.click('#skyMenu [data-sky="Sunset"]');
  await sleep(5000); // 等 HDR 异步 load
  const s2 = await state();
  await page.screenshot({ path: `${OUT}/sunset-2-after.png` });

  const report = { s0, s1, s2, errs: errs.slice(-12), reqfail: reqfail.slice(-8), net4xx: net4xx.slice(-8) };
  fs.writeFileSync(`${OUT}/sunset-report.json`, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  await browser.close();
})().catch(e => { console.error('FATAL', e); process.exit(1); });
