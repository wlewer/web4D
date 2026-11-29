// 验：窗口裁剪 + native4d（GPU 求值）的猫首段，t∈[0,5] 内应无跨段外推。
const { chromium } = require('C:/Users/boston/.workbuddy/binaries/node/workspace/node_modules/playwright');

const BASE = 'http://127.0.0.1:5180/engine/';
const ONNX = process.argv[2] || '/engine/models/real4dgs-cat-seg00.4d.onnx';
const MOTION = process.argv[3] || '/engine/models/real4dgs-cat-seg00.motion.bin';
const DUR = process.argv[4] || '5';
const TAG = process.argv[5] || 'nat5';

(async () => {
  const browser = await chromium.launch({
    headless: false, channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
  });
  const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
  const errs = [];
  page.on('pageerror', e => errs.push(String(e)));
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text().slice(0, 200)); });

  const url = `${BASE}?asset=${ONNX}&motion=${MOTION}&duration=${DUR}&orbit=0&name=cat-${TAG}&embed=1&selfplay=1`;
  for (let attempt = 0; attempt < 4; attempt++) {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    const ok = await page.waitForFunction(() => {
      const s = document.getElementById('statusLine');
      return s && (s.textContent.includes('就绪') || s.textContent.includes('加载失败') || s.textContent.includes('未挂载'));
    }, null, { timeout: 180000 }).then(() => true).catch(() => false);
    const st = await page.evaluate(() => document.getElementById('statusLine')?.textContent || '');
    console.log('attempt', attempt, ok, JSON.stringify(st));
    if (st.includes('就绪')) break;
  }
  await page.waitForTimeout(1500);

  for (const f of [0.1, 0.5, 0.9]) {
    await page.evaluate((ff) => {
      const pb = document.getElementById('playBtn');
      if (pb && pb.textContent.includes('暂停')) pb.click();
      const s = document.getElementById('timeSlider');
      s.value = String(ff);
      s.dispatchEvent(new Event('input', { bubbles: true }));
    }, f);
    await page.waitForTimeout(1200);
    const st = await page.evaluate(() => ({
      status: document.getElementById('statusLine')?.textContent,
      time: document.getElementById('timeValue')?.textContent,
      fps: document.getElementById('fps')?.textContent,
    }));
    console.log(TAG, f, JSON.stringify(st));
    await page.screenshot({ path: `D:/HBuilderProjects/web4D/verify/cat-${TAG}-t${Math.round(f * 100)}.png` });
  }
  console.log('ERRORS', errs.slice(-6));
  await browser.close();
})();
