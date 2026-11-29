/* 运行时取证：Player 双轴操控性能 / 内存 / 交互边界。
 * 不动产品代码，只做观测。前置：start-4dgs.bat --web4d 已起 :8001/:5174。
 * 运行：NODE_PATH=/d/HBuilderProjects/web3D/node_modules node verify/probe_player_audit.cjs
 *
 * 环境局限：无头 Chromium 走 SwiftShader 软件渲染，FPS/耗时只能作相对比较，
 * 不是桌面 Iris Xe + 真 GPU 的线上数值。
 */
const { chromium } = require('playwright');
const fs = require('fs');

const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:5180';
const PID = process.env.PROBE_PROJECT || '82e0fdfb-4ad2-4566-9eea-abc8bc9f9a28';
const AID = process.env.PROBE_ASSET || '8ef88d3b-eb41-4002-bfe4-8fa1216548c6';
const DIR = 'D:/HBuilderProjects/web4D/verify/out/audit';
fs.mkdirSync(DIR, { recursive: true });
const shot = (name) => `${DIR}/${name}.png`;

const stats = (arr) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const q = (p) => s[Math.min(s.length - 1, Math.floor(s.length * p))];
  const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
  return {
    n: arr.length,
    mean_ms: +mean.toFixed(2),
    p50_ms: +q(0.5).toFixed(2),
    p95_ms: +q(0.95).toFixed(2),
    max_ms: +s[s.length - 1].toFixed(2),
    fps: +(1000 / mean).toFixed(1),
    long_frames_gt33ms: arr.filter((x) => x > 33.3).length,
  };
};

(async () => {
  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-precise-memory-info'],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

  // new Image() 是游离对象，不在 DOM 里，querySelector 恒 null —— 必须包构造函数抓真实实例
  await page.addInitScript(() => {
    window.__imgs = [];
    const Orig = window.Image;
    const Wrapped = function (...args) {
      const im = new Orig(...args);
      window.__imgs.push(im);
      return im;
    };
    Wrapped.prototype = Orig.prototype;
    window.Image = Wrapped;
  });

  const errors = [], failed = [], frameReqs = new Set();
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 180)); });
  page.on('pageerror', (e) => errors.push('PAGEERROR ' + String(e.message).slice(0, 180)));
  page.on('request', (r) => { if (r.url().includes('/frames/')) frameReqs.add(r.url()); });
  page.on('requestfailed', (r) => failed.push(r.url().slice(0, 120) + ' ' + (r.failure()?.errorText || '')));

  await page.goto(`${BASE}/player?project=${PID}&asset=${AID}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(3000);

  const heapBefore = await page.evaluate(() => performance.memory?.usedJSHeapSize ?? null);
  const btn = page.getByRole('button', { name: '加载生成素材' });
  if (!(await btn.isDisabled())) await btn.click();
  await page.waitForTimeout(7000);

  const loaded = await page.evaluate(() => {
    const imgs = window.__imgs || [];
    const res = performance.getEntriesByType('resource').filter((r) => r.name.includes('/frames/'));
    return {
      image_objects: imgs.length,
      images_complete: imgs.filter((i) => i.complete && i.naturalWidth > 0).length,
      natural_size: imgs[0] ? [imgs[0].naturalWidth, imgs[0].naturalHeight] : null,
      heap_mb: performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null,
      heap_limit_mb: performance.memory ? +(performance.memory.jsHeapSizeLimit / 1048576).toFixed(1) : null,
      frame_resources: res.length,
      transfer_mb: +(res.reduce((a, r) => a + (r.encodedBodySize || 0), 0) / 1048576).toFixed(2),
      decoded_mb_estimate: +(imgs.length * (imgs[0]?.naturalWidth || 1280) * (imgs[0]?.naturalHeight || 720) * 4 / 1048576).toFixed(1),
      slowest_frame_ms: +Math.max(0, ...res.map((r) => r.duration)).toFixed(1),
      view_axis_slider_present: !!document.querySelector('[aria-label="4DGS 视角轴"]'),
      time_axis_slider_present: !!document.querySelector('[aria-label="播放时间轴"]'),
      canvas_count: document.querySelectorAll('canvas').length,
      canvas_sizes: [...document.querySelectorAll('canvas')].map((c) => [c.width, c.height]),
    };
  });

  // rAF 采样器：静置 -> 拖拽 -> 松手惯性，三段分别统计
  await page.evaluate(() => {
    window.__seg = 'idle';
    window.__samples = { idle: [], drag: [], release: [] };
    let last = performance.now();
    const tick = (t) => {
      window.__samples[window.__seg].push(t - last);
      last = t;
      window.__raf = requestAnimationFrame(tick);
    };
    window.__raf = requestAnimationFrame(tick);
  });

  await page.waitForTimeout(2000);
  await page.screenshot({ path: shot('perf-idle') });

  const box = await page.locator('canvas').first().boundingBox();
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  await page.evaluate(() => { window.__seg = 'drag'; });
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 180, cy, { steps: 6 });
  await page.screenshot({ path: shot('perf-drag-mid') });
  await page.mouse.move(cx + 360, cy, { steps: 6 });
  await page.mouse.up();
  await page.evaluate(() => { window.__seg = 'release'; });
  await page.screenshot({ path: shot('perf-release-0') });
  await page.waitForTimeout(150);
  await page.screenshot({ path: shot('perf-release-150') });
  await page.waitForTimeout(250);
  await page.screenshot({ path: shot('perf-release-400') });
  await page.screenshot({ path: shot('perf-drag-end') });
  await page.waitForTimeout(800);

  const samples = await page.evaluate(() => {
    cancelAnimationFrame(window.__raf);
    return window.__samples;
  });

  // 时间轴推进：1 秒间隔读 slider value
  const readTime = () => page.evaluate(() =>
    Number(document.querySelector('[aria-label="播放时间轴"]')?.value ?? -1));
  const t0 = await readTime();
  await page.waitForTimeout(1000);
  const t1 = await readTime();

  // 交互边界：在左侧栏（非画布区域）拖拽，观察画面是否被误转视角
  await page.screenshot({ path: shot('perf-sidebar-before') });
  await page.mouse.move(90, 300);
  await page.mouse.down();
  await page.mouse.move(90 + 300, 300, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  await page.screenshot({ path: shot('perf-sidebar-after') });

  await browser.close();

  console.log(JSON.stringify({
    env: 'headless Chromium / SwiftShader software rendering (relative numbers only)',
    heap_before_mb: heapBefore ? +(heapBefore / 1048576).toFixed(1) : null,
    loaded,
    frame_requests: frameReqs.size,
    errors: errors.slice(0, 8),
    failed: failed.slice(0, 6),
    raf: Object.fromEntries(Object.entries(samples).map(([k, v]) => [k, stats(v.slice(1))])),
    timeline: { t0_s: t0, t1_s: t1, advanced_s: +(t1 - t0).toFixed(2), expect: '~1.0 (2s 循环内)' },
    screenshots: ['perf-idle', 'perf-drag-mid', 'perf-drag-end', 'perf-release-0',
      'perf-release-150', 'perf-release-400', 'perf-sidebar-before', 'perf-sidebar-after']
      .map((n) => shot(n)),
  }, null, 2));
})().catch((e) => { console.error('PROBE_FAIL', e); process.exit(1); });
