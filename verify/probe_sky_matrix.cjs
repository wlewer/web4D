/** 天空切换矩阵：逐个 HDR 天空切换后截图，判断模型消失是 Sunset 特有还是全部 HDR。
 *  并在 Sunset 后切回「无」看是否可恢复。headed Chrome + aim-high。 */
const { chromium } = require('C:/Users/boston/.workbuddy/binaries/node/workspace/node_modules/playwright');
const fs = require('fs');
const OUT = 'D:/HBuilderProjects/web4D/verify/out/gracia-store/pick-three/sky-matrix';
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

  const switchSky = async (name) => {
    await page.click('#skyToggle');
    await sleep(250);
    await page.click(`#skyMenu [data-sky="${name}"]`);
    await sleep(5000);
    await page.screenshot({ path: `${OUT}/${name.replace(/\s+/g, '-')}.png` });
    return page.evaluate(() => ({
      sky: document.querySelector('#skyToggle')?.textContent,
      dbg: typeof window.__graciaDebug === 'function' ? window.__graciaDebug() : null,
    }));
  };

  const results = {};
  results['None-初始'] = await page.evaluate(() => ({
    sky: document.querySelector('#skyToggle')?.textContent,
    dbg: typeof window.__graciaDebug === 'function' ? window.__graciaDebug() : null,
  }));
  await page.screenshot({ path: `${OUT}/None-初始.png` });

  for (const name of ['Sunset', 'Street Dome', 'Night', 'Sunrise', 'Rosendal Sunset', 'None']) {
    results[name] = await switchSky(name);
  }

  fs.writeFileSync(`${OUT}/report.json`, JSON.stringify({ results, errs: errs.slice(-10) }, null, 2));
  console.log(JSON.stringify({ results, errs: errs.slice(-10) }, null, 2));
  await browser.close();
})().catch(e => { console.error('FATAL', e); process.exit(1); });
