const { chromium } = require('C:/Users/boston/.workbuddy/binaries/node/workspace/node_modules/playwright');

(async () => {
  const browser = await chromium.launch({
    headless: false,
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist']
  });
  const page = await browser.newPage({ viewport: { width: 1360, height: 860 } });
  const logs = [];
  page.on('console', m => logs.push(m.type() + ': ' + m.text()));
  page.on('pageerror', e => logs.push('pageerror: ' + String(e)));
  page.on('requestfailed', r => logs.push('reqfail: ' + r.url() + ' ' + (r.failure()?.errorText || '')));
  page.on('dialog', async d => { logs.push('dialog: ' + d.message().slice(0, 200)); await d.dismiss(); });

  await page.goto('http://127.0.0.1:5180/engine/', { waitUntil: 'domcontentloaded', timeout: 60000 });
  try {
    await page.waitForFunction(() => {
      const s = document.getElementById('statusLine');
      return s && (s.textContent.includes('就绪') || s.textContent.includes('加载失败'));
    }, { timeout: 90000 });
  } catch (e) { logs.push('wait status timeout: ' + String(e)); }

  await page.waitForTimeout(2500);
  const state = await page.evaluate(() => ({
    status: document.getElementById('statusLine')?.textContent,
    fps: document.getElementById('fps')?.textContent,
    points: document.getElementById('pointCount')?.textContent,
    time: document.getElementById('timeValue')?.textContent,
    play: document.getElementById('playBtn')?.textContent,
    models: window.gaussianApp?.getModels?.(),
    noWebGPU: !document.getElementById('noWebGPU')?.classList.contains('hidden'),
    errorModal: !document.getElementById('errorModal')?.classList.contains('hidden')
  }));
  console.log('=== STATE ===');
  console.log(JSON.stringify(state, null, 2));
  await page.screenshot({ path: 'D:/HBuilderProjects/web4D/verify/viewer-v1-auto.png' });

  // 手动定格到 t=0.5
  await page.evaluate(() => {
    const s = document.getElementById('timeSlider');
    s.value = '0.5';
    s.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForTimeout(1400);
  const manual = await page.evaluate(() => ({
    time: document.getElementById('timeValue')?.textContent,
    status: document.getElementById('statusLine')?.textContent,
    play: document.getElementById('playBtn')?.textContent
  }));
  console.log('=== MANUAL t=0.5 ===', JSON.stringify(manual));
  await page.screenshot({ path: 'D:/HBuilderProjects/web4D/verify/viewer-v1-t05.png' });

  // 自由视角
  await page.mouse.move(520, 430);
  await page.mouse.down();
  await page.mouse.move(780, 320, { steps: 14 });
  await page.mouse.up();
  await page.waitForTimeout(1000);
  await page.screenshot({ path: 'D:/HBuilderProjects/web4D/verify/viewer-v1-orbit.png' });

  console.log('=== LOGS (last 45) ===');
  console.log(logs.slice(-45).join('\n'));
  await browser.close();
})();
