/** 运行时验证：点「地台」按钮能隐藏/恢复中心圆盘，且天空切换不覆盖用户选择。
 *  用 headed Chrome（有 WebGL），截图 + __pedestalVisible() 双证据。 */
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
  const net404 = [];
  page.on('pageerror', e => errs.push(String(e).slice(0, 200)));
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text().slice(0, 200)); });
  page.on('response', r => { if (r.status() >= 400) net404.push(`${r.status()} ${r.url().slice(0, 180)}`); });

  await page.goto('http://127.0.0.1:5180/gracia/?mint=il-pizzaiolo',
    { waitUntil: 'domcontentloaded', timeout: 90000 });
  await sleep(16000);
  await page.mouse.click(640, 400); // 用户手势启动播放
  await sleep(2500);

  const state = () => page.evaluate(() => ({
    visible: typeof window.__pedestalVisible === 'function' ? window.__pedestalVisible() : null,
    btnText: document.querySelector('#pedestalBtn')?.textContent || '',
    btnTitle: document.querySelector('#pedestalBtn')?.title || '',
    toggledClass: document.querySelector('#pedestalBtn')?.classList.contains('on') || false,
  }));

  const before = await state();
  await page.screenshot({ path: `${OUT}/pedestal-on.png` });

  await page.click('#pedestalBtn');
  await sleep(700);
  const afterHide = await state();
  await page.screenshot({ path: `${OUT}/pedestal-off.png` });

  // 切天空再切回「无」，用户显式隐藏必须保持（不被预设覆盖）
  await page.evaluate(() => {
    const dd = document.querySelector('#skyDD');
    const item = dd?.querySelector('[data-sky="Sunset"]');
    if (item) item.click();
  });
  await sleep(1500);
  const afterSky = await state();

  await page.click('#pedestalBtn');
  await sleep(700);
  const afterShow = await state();
  await page.screenshot({ path: `${OUT}/pedestal-restore.png` });

  const report = {
    before, afterHide, afterSky, afterShow,
    errors: errs.slice(-8), net404: net404.slice(-8),
    verdict: {
      初始可见: before.visible === true,
      点击后隐藏: afterHide.visible === false && afterHide.btnTitle === '显示地台',
      切天空保持隐藏: afterSky.visible === false,
      再点恢复: afterShow.visible === true && afterShow.btnTitle === '隐藏地台',
      无JS错误: errs.length === 0,
    },
  };
  fs.writeFileSync(`${OUT}/pedestal-toggle.json`, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  await browser.close();
  const ok = Object.values(report.verdict).every(Boolean);
  process.exit(ok ? 0 : 1);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
