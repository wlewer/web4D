/** 验证作品墙 iframe 内「地台」按钮可见且可点（防父页面 header 遮挡）。
 *  headed Chrome；检查 iframe 内按钮坐标 → 父页面 elementFromPoint 命中 iframe → 真实鼠标点击。 */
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
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  const errs = [];
  page.on('pageerror', e => errs.push(String(e).slice(0, 160)));

  await page.goto('http://127.0.0.1:5180/wall', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(3000);
  const pizza = page.locator('.grid button[title]').filter({ hasText: '披萨' }).first();
  if (!await pizza.count()) throw new Error('作品墙找不到「披萨师」卡片');
  await pizza.click();
  await sleep(16000);
  await page.mouse.click(800, 500); // 用户手势
  await sleep(2000);

  const frame = page.frameLocator('iframe').first();
  const btn = frame.locator('#pedestalBtn');
  const box = await btn.boundingBox();
  const frameEl = await page.locator('iframe').first().evaluate(el => {
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  });
  // 父页面该坐标实际命中的元素（判断是否被 header 遮挡）
  const hit = box ? await page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y);
    return { tag: el?.tagName || '', cls: String(el?.className || '').slice(0, 80) };
  }, { x: box.x + box.width / 2, y: box.y + box.height / 2 }) : null;

  const realFrame = page.frames().find(f => f !== page.mainFrame() && f.url().includes('/gracia/'));
  if (!realFrame) throw new Error('找不到 /gracia/ iframe 的 Frame 对象');
  const readState = () => realFrame.evaluate(() => ({
    visible: typeof window.__pedestalVisible === 'function' ? window.__pedestalVisible() : null,
    title: document.querySelector('#pedestalBtn')?.title || '',
  }));

  const before = await readState();
  await page.screenshot({ path: `${OUT}/wall-pedestal-on.png` });
  if (box) {
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await sleep(700);
  }
  const after = await readState();
  await page.screenshot({ path: `${OUT}/wall-pedestal-off.png` });

  const verdict = {
    iframe存在: await page.locator('iframe').count() > 0,
    按钮有坐标: !!box && box.width > 0,
    按钮未被父页面遮挡: hit?.tag === 'IFRAME',
    初始圆盘可见: before.visible === true,
    点击后隐藏: after.visible === false && after.title === '显示地台',
    无JS错误: errs.length === 0,
  };
  const report = { frameEl, box, hit, before, after, errors: errs.slice(-5), verdict };
  fs.writeFileSync(`${OUT}/wall-pedestal-click.json`, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  await browser.close();
  process.exit(Object.values(verdict).every(Boolean) ? 0 : 1);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
