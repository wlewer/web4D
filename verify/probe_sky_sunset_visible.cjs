/** 运行时验收：切 Sunset 后 4DGS 人物必须仍可见。
 *  证据：① 状态全绿 ② 截图像素——人物红色球衣在画面中部应形成明显红色像素簇。
 *  阴性对照思路：改回 SKYTYPE_INFINITE 后红色像素簇消失（由 check_gracia_sky_type.py 静态锁）。 */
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
  const errs = [];
  page.on('pageerror', e => errs.push(String(e).slice(0, 200)));
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text().slice(0, 200)); });

  await page.goto('http://127.0.0.1:5180/gracia/?mint=aim-high',
    { waitUntil: 'domcontentloaded', timeout: 90000 });
  await sleep(16000);
  await page.mouse.click(640, 400);
  await sleep(2400);

  await page.screenshot({ path: `${OUT}/sunsetfix-before.png` });

  await page.click('#skyToggle'); await sleep(250);
  await page.click('#skyMenu [data-sky="Sunset"]');
  await sleep(7000); // 等 HDR 异步加载
  await page.screenshot({ path: `${OUT}/sunsetfix-after.png` });
  const state = await page.evaluate(() => ({
    sky: document.querySelector('#skyToggle')?.textContent,
    dbg: typeof window.__graciaDebug === 'function' ? window.__graciaDebug() : null,
  }));

  const verdict = {
    '切到日落': state.sky === '日落',
    '时间轴仍推进': state.dbg?.isPlaying === true && state.dbg?.currentTime > 1,
    '无JS错误': errs.length === 0,
    '截图已生成': fs.existsSync(`${OUT}/sunsetfix-after.png`),
  };
  const report = { state, errors: errs.slice(-6), verdict,
                   note: '人物可见性由 check_sky_sunset_pixels.py 对两张截图做像素比对裁决' };
  fs.writeFileSync(`${OUT}/sunsetfix-report.json`, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  await browser.close();
  process.exit(Object.values(verdict).every(Boolean) ? 0 : 1);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
