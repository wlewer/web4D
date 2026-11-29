/* P0-3 机制复核 + 阴性对照：合成事件直接派发到 window，
 * 检验「mousedown 挂在 window」是否真的会让非画布区的拖拽转动视角。
 * 改前：base -> window 应显著变化；改后（监听收进 mount）：应≈0。
 * 画布内真实拖拽始终应显著变化（阳性对照）。
 *
 * 前置：start-4dgs.bat --web4d
 * 运行：PROBE_TAG=before NODE_PATH=... node verify/probe_event_scope.cjs
 *       PROBE_TAG=after  NODE_PATH=... node verify/probe_event_scope.cjs
 */
const { chromium } = require('playwright');
const fs = require('fs');

const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:5180';
const PID = process.env.PROBE_PROJECT || '82e0fdfb-4ad2-4566-9eea-abc8bc9f9a28';
const AID = process.env.PROBE_ASSET || '8ef88d3b-eb41-4002-bfe4-8fa1216548c6';
const TAG = process.env.PROBE_TAG || 'before';
const DIR = 'D:/HBuilderProjects/web4D/verify/out/audit';
fs.mkdirSync(DIR, { recursive: true });
const shot = (n) => `${DIR}/scope-${TAG}-${n}.png`;

(async () => {
  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message).slice(0, 160)));

  await page.addInitScript(() => {
    window.__evt = { down: 0, move: 0, up: 0, targets: [] };
    window.addEventListener('mousedown', (e) => {
      window.__evt.down++;
      window.__evt.targets.push(e.target?.tagName || '?');
    });
    window.addEventListener('mousemove', () => { window.__evt.move++; });
    window.addEventListener('mouseup', () => { window.__evt.up++; });
  });

  await page.goto(`${BASE}/player?project=${PID}&asset=${AID}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(3000);
  const btn = page.getByRole('button', { name: '加载生成素材' });
  if (!(await btn.isDisabled())) await btn.click();
  await page.waitForTimeout(7000);

  await page.getByRole('button', { name: '暂停' }).click();
  const cb = page.locator('input[type=checkbox]').first();
  if (await cb.isChecked()) await cb.uncheck();
  await page.waitForTimeout(1500);

  await page.evaluate(() => { window.__evt = { down: 0, move: 0, up: 0, targets: [] }; });
  await page.screenshot({ path: shot('base') });

  // 合成事件：模拟在侧栏（x=90,y=300）按下并向右拖 300px，直接派发到 window
  await page.evaluate(() => {
    const fire = (type, x) => window.dispatchEvent(
      new MouseEvent(type, { clientX: x, clientY: 300, bubbles: true, view: window }));
    fire('mousedown', 90);
    for (let i = 1; i <= 10; i++) fire('mousemove', 90 + i * 30);
    fire('mouseup', 390);
  });
  await page.waitForTimeout(700);
  await page.screenshot({ path: shot('window') });
  const evt = await page.evaluate(() => window.__evt);

  // 阳性对照：画布内真实拖拽
  const box = await page.locator('canvas').first().boundingBox();
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 220, cy, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(700);
  await page.screenshot({ path: shot('canvas') });

  await browser.close();
  console.log(JSON.stringify({
    tag: TAG,
    window_events: { down: evt.down, move: evt.move, up: evt.up, targets: evt.targets.slice(0, 4) },
    expect: TAG === 'before'
      ? 'base->window 应显著（window 级监听被触发）'
      : 'base->window 应≈0（监听已收进 mount），window->canvas 仍显著',
    errors,
    shots: ['base', 'window', 'canvas'].map(shot),
  }, null, 2));
})().catch((e) => { console.error('PROBE_FAIL', e); process.exit(1); });
