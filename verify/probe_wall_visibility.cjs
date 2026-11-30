/**
 * 运行时验收：资产库展示开关 → 作品墙网格显隐（带还原，测完不留痕）。
 * 场景：real4dgs 关「披萨师」→ wall 卡片 29→28 且无披萨师 → real4dgs 开回 → wall 恢复 29。
 * 用法：NODE_PATH=/d/HBuilderProjects/web3D/node_modules node verify/probe_wall_visibility.cjs
 */
const { chromium } = require('playwright');
const fs = require('fs');

const OUT = 'D:/HBuilderProjects/web4D/verify/out/wall-visibility';
fs.mkdirSync(OUT, { recursive: true });

const BASE = 'http://127.0.0.1:5180';
const TARGET = '披萨师';          // mint-il-pizzaiolo 的中文名（Real4DGS NAME_ZH）
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(String(e).slice(0, 200)));
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text().slice(0, 200)); });

  const goLibrary = async () => {
    await page.goto(`${BASE}/real4dgs`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(3000);
  };
  const goWall = async () => {
    await page.goto(`${BASE}/wall`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(2800);
  };
  // 作品墙网格是 button[title]；资产库统一布局后同一网格里还有转码/播放按钮，
  // 因此只在 wall 页统计卡片，library 页只统计显隐开关，避免把操作按钮误算成卡片。
  const snap = async (isWall) => page.evaluate(({ name, isWall }) => {
    const wallBtns = isWall ? [...document.querySelectorAll('.grid button[title]')] : [];
    const libBtns = [...document.querySelectorAll('button[aria-label]')].filter(b =>
      /^(隐藏|显示) /.test(b.getAttribute('aria-label') || ''));
    return {
      wallCards: wallBtns.length,
      wallHasTarget: wallBtns.some(b => (b.textContent || '').includes(name)),
      libToggles: libBtns.length,
      targetToggle: libBtns.find(b => (b.getAttribute('aria-label') || '').includes(name))?.getAttribute('aria-label') || null,
      sectionTitle: [...document.querySelectorAll('div')].some(d => d.textContent?.trim() === '作品墙展示控制'),
    };
  }, { name: TARGET, isWall });

  const report = {};
  try {
    // 1) 资产库初始态
    await goLibrary();
    report.libraryBefore = await snap(false);
    await page.screenshot({ path: `${OUT}/library-before.png`, fullPage: true });

    // 2) 关闭目标
    await page.locator(`button[aria-label^="隐藏 ${TARGET}"]`).first().click({ timeout: 8000 });
    await sleep(1000);
    report.afterToggle = await snap(false);

    // 3) 作品墙：应少一张且无目标
    await goWall();
    report.wallHidden = await snap(true);
    await page.screenshot({ path: `${OUT}/wall-hidden.png`, fullPage: true });

    // 4) 回资产库恢复（ Placeholder：若中途失败，finally 里也会兜底恢复）
    await goLibrary();
    await page.locator(`button[aria-label^="显示 ${TARGET}"]`).first().click({ timeout: 8000 });
    await sleep(1000);

    // 5) 作品墙恢复
    await goWall();
    report.wallRestored = await snap(true);
    await page.screenshot({ path: `${OUT}/wall-restored.png`, fullPage: true });

    const b = report.libraryBefore, h = report.wallHidden, r = report.wallRestored;
    report.verdict = {
      '资产库有展示控制台': b.sectionTitle === true && b.libToggles >= 20,
      '初始目标为显示中': b.targetToggle?.startsWith('隐藏') === true,
      '关闭后按钮变为显示': report.afterToggle.targetToggle?.startsWith('显示') === true,
      '作品墙卡片减一': h.wallCards === b.libToggles - 1,
      '作品墙无目标卡片': h.wallHasTarget === false,
      '恢复后卡片数还原': r.wallCards === b.libToggles,
      '恢复后目标卡片回来': r.wallHasTarget === true,
      '无JS错误': errs.length === 0,
    };
    report.errors = errs.slice(0, 6);
  } catch (e) {
    report.fatal = String(e).slice(0, 300);
    // 兜底还原：若配置处于关闭态，点回显示
    try {
      await goLibrary();
      const btn = page.locator(`button[aria-label^="显示 ${TARGET}"]`).first();
      if (await btn.count()) { await btn.click({ timeout: 5000 }); await sleep(600); }
      report.recovered = true;
    } catch (ee) { report.recovered = false; report.recoverErr = String(ee).slice(0, 200); }
  } finally {
    console.log(JSON.stringify(report, null, 2));
    await browser.close();
  }
})().catch(e => { console.error('FATAL', e); process.exit(1); });
