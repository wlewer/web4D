#!/usr/bin/env node
/**
 * 双语字幕运行时门：Gracia Doctor（含音频解锁）与自研引擎 timtalk 必须出现中英双语且可切模式。
 * 依赖 :5180；失败会明确打印页面状态，便于区分「字幕没加载」与「时钟没走」。
 */
const path = require('path');
const candidates = [
  'C:/Users/boston/.workbuddy/binaries/node/workspace/node_modules/playwright',
  path.resolve(__dirname, '../frontend/node_modules/playwright'),
];
let chromium = null;
for (const c of candidates) {
  try { ({ chromium } = require(c)); break; } catch { /* next */ }
}
if (!chromium) { console.error('SKIP 未找到 playwright'); process.exit(0); }

const HOST = 'http://127.0.0.1:5180';
const results = [];
const check = (id, name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${name}${detail ? ' :: ' + detail : ''}`); };

async function waitText(page, sel, timeout = 12000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const v = await page.evaluate((s) => document.querySelector(s)?.textContent?.trim() || '', sel);
    if (v) return v;
    await page.waitForTimeout(400);
  }
  return '';
}

(async () => {
  const browser = await chromium.launch({
    headless: true, channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'],
  });

  // 1) Gracia Doctor：39.9s 英文对白
  {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(`${HOST}/gracia/?stream=70e1cf71-2293-4e5e-a0c2-82247087388f&probe=subs`, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
    await page.waitForTimeout(7000);
    await page.mouse.click(700, 450);
    const zh = await waitText(page, '#subsOv .sz');
    const en = await page.evaluate(() => document.querySelector('#subsOv .se')?.textContent?.trim() || '');
    const btn = await page.evaluate(() => getComputedStyle(document.querySelector('#subsMode')).display !== 'none');
    check('R1', 'Gracia Doctor 中文字幕出现', !!zh, zh.slice(0, 40));
    check('R2', 'Gracia Doctor 英文字幕出现', !!en, en.slice(0, 50));
    check('R3', '字幕模式按钮常驻', btn);
    await page.screenshot({ path: 'verify/out/check-subtitles-gracia.png' });
    await page.close();
  }

  // 2) 自研引擎 timtalk：中文讲解
  {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(`${HOST}/engine/?model=timtalk&probe=subs`, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
    await page.waitForTimeout(7000);
    const sound = page.locator('text=开启原声');
    if (await sound.count()) await sound.first().click().catch(() => {});
    const zh = await waitText(page, '#web4d-subs .zh');
    const en = await page.evaluate(() => document.querySelector('#web4d-subs .en')?.textContent?.trim() || '');
    check('R4', '引擎 timtalk 中文字幕出现', !!zh, zh.slice(0, 40));
    check('R5', '引擎 timtalk 英文字幕出现', !!en, en.slice(0, 50));
    await page.screenshot({ path: 'verify/out/check-subtitles-engine.png' });
    await page.close();
  }

  await browser.close();
  const passed = results.filter(Boolean).length;
  console.log(`\n${passed}/${results.length}`);
  process.exit(passed === results.length ? 0 : 1);
})();
