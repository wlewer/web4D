// 验：同一份猫 ONNX，按「分段窗口 5s」与「整条 56.5s」两种时长播放的差异。
// 目的：证明头/噪点问题是时间轴被拉长导致的外推，不是资产损坏。
const { chromium } = require('C:/Users/boston/.workbuddy/binaries/node/workspace/node_modules/playwright');

const BASE = 'http://127.0.0.1:5180/engine/';
const ASSET = '/engine/models/real4dgs-cat-hq.onnx';

async function shot(page, dur, frac, path) {
  const url = `${BASE}?asset=${ASSET}&duration=${dur}&orbit=0&name=cat-probe&embed=1&selfplay=1`;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => {
    const s = document.getElementById('statusLine');
    return s && (s.textContent.includes('就绪') || s.textContent.includes('加载失败'));
  }, null, { timeout: 180000 });
  await page.waitForTimeout(1200);
  // 暂停后定格到指定比例
  await page.evaluate((f) => {
    const pb = document.getElementById('playBtn');
    if (pb && !pb.textContent.includes('暂停')) pb.click(); // 若在播放先暂停
    const s = document.getElementById('timeSlider');
    s.value = String(f);
    s.dispatchEvent(new Event('input', { bubbles: true }));
  }, frac);
  await page.waitForTimeout(1500);
  const st = await page.evaluate(() => ({
    status: document.getElementById('statusLine')?.textContent,
    time: document.getElementById('timeValue')?.textContent,
    points: document.getElementById('pointCount')?.textContent,
    fps: document.getElementById('fps')?.textContent,
  }));
  await page.screenshot({ path });
  return st;
}

(async () => {
  const browser = await chromium.launch({
    headless: false, channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errs = [];
  page.on('pageerror', e => errs.push(String(e)));
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text().slice(0, 160)); });

  const dur = Number(process.argv[2] || 5);
  const tag = process.argv[3] || `w${dur}`;
  for (const f of [0.1, 0.5, 0.9]) {
    const st = await shot(page, dur, f, `D:/HBuilderProjects/web4D/verify/cat-${tag}-t${Math.round(f * 100)}.png`);
    console.log(tag, f, JSON.stringify(st));
  }
  console.log('ERRORS', errs.slice(-8));
  await browser.close();
})();
