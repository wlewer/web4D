/** 验证商店 KO mint 在本地播放器里「人物真的可见」（不是只有舞台）。 */
const { chromium } = require('C:/Users/boston/.workbuddy/binaries/node/workspace/node_modules/playwright');
const fs = require('fs');
const OUT = 'D:/HBuilderProjects/web4D/verify/out/runtime/gracia-mint';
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

  await page.goto('http://127.0.0.1:5180/gracia/', { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForTimeout(6000);

  // 打开场景源下拉，点 KO（商店）
  await page.locator('#srcToggle').click();
  await page.waitForTimeout(500);
  const items = await page.locator('#srcMenu .dd-item').allTextContents();
  const ko = page.locator('#srcMenu .dd-item', { hasText: 'KO' }).first();
  const found = await ko.count();
  if (!found) {
    console.log(JSON.stringify({ error: 'KO not in dropdown', items }, null, 2));
    await browser.close(); process.exit(1);
  }
  await ko.click();
  await page.waitForTimeout(14000);
  await page.mouse.click(640, 400);
  await page.waitForTimeout(3000);
  await page.screenshot({ path: `${OUT}/ko-visible.png` });

  const state = await page.evaluate(() => ({
    dbg: typeof window.__graciaDebug === 'function' ? window.__graciaDebug() : null,
    title: document.querySelector('#srcToggle')?.textContent || '',
  }));

  const report = { dropdown: items, clicked: 'KO', state, errors: errs.slice(-6) };
  fs.writeFileSync(`${OUT}/ko-visible.json`, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  await browser.close();
})().catch(e => { console.error('FATAL', e); process.exit(1); });
