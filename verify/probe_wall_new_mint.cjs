/**
 * 运行时验证：作品墙网格出现新下载的商店 mint，且能点开播放。
 * 用真实 Chromium 打开 5180/wall，统计卡片、点开 The Swing、抓 iframe 与截图。
 */
const { chromium } = require('playwright');
const path = require('path');

const OUT = path.resolve(__dirname, 'out/gracia-store/pick-three');
(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));

  await page.goto('http://127.0.0.1:5180/wall', { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForTimeout(3000);

  const cards = await page.evaluate(() =>
    [...document.querySelectorAll('.grid button[title]')].map((b) => ({
      title: b.getAttribute('title') || '',
      name: (b.querySelector('span.truncate')?.textContent || '').trim(),
    })));
  console.log(`=== 网格卡片 ${cards.length} 张 ===`);
  for (const c of cards) console.log(`  ${c.name}  | ${c.title.slice(0, 70)}`);

  const mintCards = cards.filter((c) => /商店|mint|秋千|转盘|格斗|转盘|高跃|粉丝|披萨/i.test(c.title + c.name));
  console.log(`\n=== 商店整包卡片 ${mintCards.length} 张 ===`);
  for (const c of mintCards) console.log('  ' + c.name);

  // 点开 The Swing（秋千）
  const swing = page.locator('.grid button[title]').filter({ hasText: '秋千' }).first();
  let opened = false, iframeSrc = '', playerText = '';
  if (await swing.count()) {
    await swing.click({ timeout: 10000 });
    await page.waitForTimeout(9000);
    const ifr = page.locator('iframe');
    opened = await ifr.count() > 0;
    iframeSrc = opened ? (await ifr.first().getAttribute('src') || '') : '';
    playerText = (await page.evaluate(() => document.body.innerText || '')).slice(0, 400);
    await page.screenshot({ path: path.join(OUT, 'wall-swing-open.png') });
  }
  await page.screenshot({ path: path.join(OUT, 'wall-grid.png'), fullPage: true });

  console.log(`\n=== 点开秋千 ===\niframe=${opened}  src=${iframeSrc}`);
  console.log(`页面文字=${playerText.replace(/\s+/g, ' ').slice(0, 200)}`);
  console.log(`\n=== JS 错误 ===\n${errs.length ? errs.join('\n') : '(无)'}`);

  const pass = mintCards.length >= 3 && opened && iframeSrc.includes('mint=the-swing');
  console.log(`\n${pass ? 'PASS' : 'FAIL'} 网格含≥3商店作品且秋千可点开`);
  await browser.close();
  process.exit(pass ? 0 : 1);
})();
