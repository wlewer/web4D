/**
 * 4dgs-viewer 宿主桥接（?embed=1）独立冒烟测试。
 * 在独立页面里 window.parent === window，可直接用 window.postMessage 模拟宿主消息，
 * 验证：UI 隐藏 / 模型就绪 / frame 能改时间 / view 能改相机位置 / 无 console error。
 */
const { chromium } = require('C:/Users/boston/.workbuddy/binaries/node/workspace/node_modules/playwright');
const OUT = 'D:/HBuilderProjects/web4D/verify';
const URL_ = 'http://127.0.0.1:5180/engine/?model=real&embed=1';

(async () => {
  const browser = await chromium.launch({
    headless: false, channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
  });
  const page = await browser.newPage({ viewport: { width: 1100, height: 720 } });
  const errs = [];
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text().slice(0, 240)); });
  page.on('pageerror', e => errs.push('pageerror: ' + String(e).slice(0, 240)));

  await page.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => {
    const s = document.getElementById('statusLine');
    return s && String(s.textContent).startsWith('就绪');
  }, { timeout: 90000 });
  await page.waitForTimeout(1500);

  const snap = () => page.evaluate(() => {
    const bar = document.querySelector('.top-bar');
    const panel = document.getElementById('sidePanel');
    const cm = window.gaussianApp?.getCameraManager?.();
    const cam = cm?.getCamera?.();
    return {
      embedClass: document.body.classList.contains('embed'),
      topBarDisplay: bar ? getComputedStyle(bar).display : null,
      panelDisplay: panel ? getComputedStyle(panel).display : null,
      t: document.getElementById('timeValue').textContent,
      points: document.getElementById('pointCount').textContent,
      camPos: cam ? Array.from(cam.positionV).map(x => +x.toFixed(4)) : null,
      canvases: document.querySelectorAll('canvas').length,
    };
  });

  const before = await snap();
  console.log('[before]', JSON.stringify(before));
  await page.screenshot({ path: `${OUT}/gs-embed-before.png` });

  // 模拟宿主下发一帧：t=0.5，视角转到 90°
  await page.evaluate(() => {
    window.postMessage({ __web4d: 'host', type: 'frame', t: 0.5, view: 0.25, playing: true }, '*');
  });
  await page.waitForTimeout(1200);
  const after = await snap();
  console.log('[after ]', JSON.stringify(after));
  await page.screenshot({ path: `${OUT}/gs-embed-after.png` });

  const tOK = after.t === '0.500';
  const posMoved = before.camPos && after.camPos &&
    Math.hypot(...after.camPos.map((v, i) => v - before.camPos[i])) > 0.05;
  const uiHidden = before.topBarDisplay === 'none' && before.panelDisplay === 'none';
  console.log('[check ] uiHidden=%s tOK=%s posMoved=%s consoleErrors=%d',
    uiHidden, tOK, posMoved, errs.length);
  if (errs.length) console.log('[errors]', errs.slice(0, 6).join(' | '));

  await browser.close();
  process.exit(uiHidden && tOK && posMoved && errs.length === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
