/** 隔离实验：切 Sunset 后逐个还原 applySkySettings 的变更，看哪一步让 4DGS 回来。
 *  步骤：Sunset(消失基线) → type=DOME → clearSkybox → clearRelight → exposure=0.65 */
const { chromium } = require('C:/Users/boston/.workbuddy/binaries/node/workspace/node_modules/playwright');
const fs = require('fs');
const OUT = 'D:/HBuilderProjects/web4D/verify/out/gracia-store/pick-three/sky-isolate';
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

  // 切 Sunset
  await page.click('#skyToggle'); await sleep(250);
  await page.click('#skyMenu [data-sky="Sunset"]');
  await sleep(5000);
  const base = await page.evaluate(() => ({
    type: window.__skyDebug.type, hasSkybox: window.__skyDebug.hasSkybox,
    exposure: window.__skyDebug.exposure,
    C: window.__skyDebug.constants,
  }));
  await page.screenshot({ path: `${OUT}/0-sunset-base.png` });

  // ① type → DOME
  await page.evaluate(() => window.__skyDebug.setType(window.__skyDebug.constants.DOME));
  await sleep(1200);
  await page.screenshot({ path: `${OUT}/1-type-dome.png` });

  // ② 再清 skybox
  await page.evaluate(() => window.__skyDebug.clearSkybox());
  await sleep(1200);
  await page.screenshot({ path: `${OUT}/2-clear-skybox.png` });

  // ③ 再清 relight
  await page.evaluate(() => window.__skyDebug.relight(null));
  await sleep(1200);
  await page.screenshot({ path: `${OUT}/3-clear-relight.png` });

  // ④ 再恢复 exposure
  await page.evaluate(() => window.__skyDebug.setExposure(0.65));
  await sleep(1200);
  await page.screenshot({ path: `${OUT}/4-exposure-065.png` });

  const report = { base, errs: errs.slice(-8) };
  fs.writeFileSync(`${OUT}/report.json`, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  await browser.close();
})().catch(e => { console.error('FATAL', e); process.exit(1); });
