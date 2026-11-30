/**
 * 运行时验收：真实 4DGS 资产库统一布局（卡片墙 / 技术清单双视图）。
 * 场景：默认卡片墙 → 切技术清单 → 来源筛选 → 搜索 → 切回卡片墙；全程无 JS 错误。
 * 用法：NODE_PATH=/d/HBuilderProjects/web3D/node_modules node verify/probe_asset_library_layout.cjs
 */
const { chromium } = require('playwright');
const fs = require('fs');

const OUT = 'D:/HBuilderProjects/web4D/verify/out/asset-library-layout';
fs.mkdirSync(OUT, { recursive: true });

const BASE = 'http://127.0.0.1:5180';
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(String(e).slice(0, 200)));
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text().slice(0, 200)); });

  const snap = () => page.evaluate(() => ({
    title: [...document.querySelectorAll('div')].some(d => d.textContent?.trim() === '作品墙展示控制'),
    viewButtons: [...document.querySelectorAll('button[aria-pressed]')].map(b => ({
      label: b.textContent?.trim() || '', pressed: b.getAttribute('aria-pressed'),
    })),
    cards: document.querySelectorAll('article').length,
    tables: document.querySelectorAll('table').length,
    rows: document.querySelectorAll('tbody tr').length,
    toggles: [...document.querySelectorAll('button[aria-label]')].filter(b =>
      /^(隐藏|显示) /.test(b.getAttribute('aria-label') || '')).length,
    fieldHelp: [...document.querySelectorAll('summary')].some(s => s.textContent?.includes('技术字段干嘛用')),
    selectOptions: [...document.querySelectorAll('select option')].map(o => o.textContent?.trim()),
    countText: [...document.querySelectorAll('span')].find(s => /^当前 \d+ 项$/.test(s.textContent?.trim() || ''))?.textContent?.trim() || '',
  }));

  const report = {};
  try {
    await page.goto(`${BASE}/real4dgs`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(3000);
    report.cards = await snap();
    await page.screenshot({ path: `${OUT}/cards.png`, fullPage: true });

    await page.getByRole('button', { name: '技术清单' }).click();
    await sleep(500);
    report.table = await snap();
    await page.screenshot({ path: `${OUT}/table.png`, fullPage: true });

    await page.locator('select').selectOption({ label: 'Gracia 商店作品（原厂渲染 · 可操控）' });
    await sleep(400);
    report.filtered = await snap();

    await page.locator('input[placeholder="搜索资产 / 中文名"]').fill('披萨师');
    await sleep(400);
    report.searched = await snap();

    await page.locator('input[placeholder="搜索资产 / 中文名"]').fill('');
    await page.locator('select').selectOption('all');
    await page.getByRole('button', { name: '卡片墙' }).click();
    await sleep(400);
    report.back = await snap();

    const c = report.cards, t = report.table, f = report.filtered, s = report.searched, b = report.back;
    report.verdict = {
      '标题唯一且视图切换存在': c.title && c.viewButtons.length === 2
        && c.viewButtons[0].pressed === 'true' && c.viewButtons[1].pressed === 'false',
      '默认只有卡片墙无表格': c.cards >= 20 && c.tables === 0,
      '切清单后只有表格无卡片': t.rows >= 20 && t.cards === 0 && t.tables === 1,
      '两视图都有显隐开关': c.toggles >= 20 && t.toggles >= 20,
      '技术字段说明常驻': c.fieldHelp && t.fieldHelp,
      '来源筛选生效': f.rows > 0 && f.rows < t.rows && f.countText === `当前 ${f.rows} 项`,
      '搜索生效': s.rows === 1,
      '切回卡片墙恢复': b.cards === c.cards && b.tables === 0,
      '无JS错误': errs.length === 0,
    };
    report.errors = errs.slice(0, 6);
  } catch (e) {
    report.fatal = String(e).slice(0, 300);
  } finally {
    console.log(JSON.stringify(report, null, 2));
    await browser.close();
  }
})().catch(e => { console.error('FATAL', e); process.exit(1); });
