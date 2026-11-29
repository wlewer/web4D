/* 阴性对照探针：冻结时间轴与自动环绕后，区分「侧栏拖拽污染」与「画面本来就在动」。
 * 前置：start-4dgs.bat --web4d 已起 :8001/:5174。
 * 运行：NODE_PATH=/d/HBuilderProjects/web3D/node_modules node verify/probe_player_controls.cjs
 */
const { chromium } = require('playwright');
const fs = require('fs');

const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:5180';
const PID = process.env.PROBE_PROJECT || '82e0fdfb-4ad2-4566-9eea-abc8bc9f9a28';
const AID = process.env.PROBE_ASSET || '8ef88d3b-eb41-4002-bfe4-8fa1216548c6';
const DIR = 'D:/HBuilderProjects/web4D/verify/out/audit';
fs.mkdirSync(DIR, { recursive: true });
const shot = (n) => `${DIR}/ctrl-${n}.png`;

(async () => {
  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-precise-memory-info'],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message).slice(0, 160)));

  await page.goto(`${BASE}/player?project=${PID}&asset=${AID}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(3000);
  const btn = page.getByRole('button', { name: '加载生成素材' });
  if (!(await btn.isDisabled())) await btn.click();
  await page.waitForTimeout(7000);

  // 冻结两个轴：暂停时间轴 + 确认自动环绕关闭
  await page.getByRole('button', { name: '暂停' }).click();
  const autoBefore = await page.locator('input[type=checkbox]').first().isChecked();
  if (autoBefore) await page.locator('input[type=checkbox]').first().uncheck();
  await page.waitForTimeout(1500);

  const state = await page.evaluate(() => ({
    timeSlider: document.querySelector('[aria-label="播放时间轴"]')?.value,
    autoChecked: document.querySelector('input[type=checkbox]')?.checked,
    pauseButton: [...document.querySelectorAll('button')].map((b) => b.innerText.trim())
      .find((t) => t === '播放' || t === '暂停'),
  }));

  // 基线：什么都不做，等与后面拖拽同样的时间
  await page.screenshot({ path: shot('base1') });
  await page.waitForTimeout(700);
  await page.screenshot({ path: shot('base2') });

  // 侧栏（非画布区）拖拽
  await page.mouse.move(90, 300);
  await page.mouse.down();
  await page.mouse.move(390, 300, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(700);
  await page.screenshot({ path: shot('sidebar-drag') });

  // 画布内拖拽（阳性对照：这一处必须显著变化）
  const box = await page.locator('canvas').first().boundingBox();
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 220, cy, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(700);
  await page.screenshot({ path: shot('canvas-drag') });

  await browser.close();
  console.log(JSON.stringify({
    frozen_state: state,
    auto_checked_before: autoBefore,
    errors,
    expect: 'base1~base2 应≈0；侧栏拖拽若≈基线则无污染、显著大于基线则全局监听污染；画布拖拽必须显著',
    shots: ['base1', 'base2', 'sidebar-drag', 'canvas-drag'].map(shot),
  }, null, 2));
})().catch((e) => { console.error('PROBE_FAIL', e); process.exit(1); });
