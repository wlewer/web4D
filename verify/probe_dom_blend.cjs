/* P0-1 浏览器内阴性对照：用真实帧在 Canvas 2D 里同时画「旧写法」与「两段式」，
 * 证明改回旧写法必须变红（不依赖 numpy 模拟，验证浏览器真实 source-over 语义）。
 * 前置：start-4dgs.bat --web4d
 * 运行：NODE_PATH=/d/HBuilderProjects/web3D/node_modules node verify/probe_dom_blend.cjs
 */
const { chromium } = require('playwright');
const fs = require('fs');

const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:5180';
const PID = process.env.PROBE_PROJECT || '82e0fdfb-4ad2-4566-9eea-abc8bc9f9a28';
const AID = process.env.PROBE_ASSET || '8ef88d3b-eb41-4002-bfe4-8fa1216548c6';
const DIR = 'D:/HBuilderProjects/web4D/verify/out/audit';
fs.mkdirSync(DIR, { recursive: true });

(async () => {
  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

  // new Image() 不在 DOM，必须包构造函数才能拿到真实帧对象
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

  await page.goto(`${BASE}/player?project=${PID}&asset=${AID}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(3000);
  const btn = page.getByRole('button', { name: '加载生成素材' });
  if (!(await btn.isDisabled())) await btn.click();
  await page.waitForTimeout(7000);

  const result = await page.evaluate(() => {
    const imgs = window.__imgs || [];
    if (imgs.length < 32) return { error: `images=${imgs.length}` };
    // loadGenerated 的构造顺序是 v 外层 / t 内层 → index 0,1,30,31
    const F = [imgs[0], imgs[1], imgs[30], imgs[31]];
    if (F.some((im) => !im.complete || !im.naturalWidth)) return { error: 'frames not decoded' };

    const W = 640, H = 360;
    const mk = () => {
      const c = document.createElement('canvas');
      c.width = W; c.height = H;
      const x = c.getContext('2d', { willReadFrequently: true });
      x.fillStyle = '#000'; x.fillRect(0, 0, W, H); // 不透明黑底，等价于 WebGL plane 丢弃 alpha
      return { c, x };
    };
    const cover = (x, im, a) => {
      x.globalAlpha = a;
      const k = Math.max(W / im.naturalWidth, H / im.naturalHeight);
      const cw = W / k, ch = H / k;
      x.drawImage(im, (im.naturalWidth - cw) / 2, (im.naturalHeight - ch) / 2,
        cw, ch, 0, 0, W, H);
      x.globalAlpha = 1;
    };
    const lum = (x) => {
      const d = x.getImageData(0, 0, W, H).data;
      let s = 0;
      for (let i = 0; i < d.length; i += 4) s += (d[i] + d[i + 1] + d[i + 2]) / 3;
      return s / (W * H) / 255;
    };
    const diff = (x1, x2) => {
      const a = x1.getImageData(0, 0, W, H).data;
      const b = x2.getImageData(0, 0, W, H).data;
      let s = 0;
      for (let i = 0; i < a.length; i += 4) s += Math.abs(a[i] - b[i]);
      return s / (W * H) / 255;
    };

    // 旧写法（Player.tsx 修复前）：clearRect + 4 次 globalAlpha=0.25 连续叠加
    const old = mk();
    F.forEach((im) => cover(old.x, im, 0.25));
    // 新写法：offA/offB 各自不透明时间混合，再按视角 alpha=0.5 交叉淡入
    const offA = mk(), offB = mk(), neu = mk();
    cover(offA.x, F[0], 1); cover(offA.x, F[1], 0.5);
    cover(offB.x, F[2], 1); cover(offB.x, F[3], 0.5);
    neu.x.drawImage(offA.c, 0, 0);
    neu.x.globalAlpha = 0.5; neu.x.drawImage(offB.c, 0, 0); neu.x.globalAlpha = 1;

    // 顺序依赖：旧写法换绘制顺序，颜色必须变；新写法不受顺序影响
    const old2 = mk();
    [F[3], F[2], F[1], F[0]].forEach((im) => cover(old2.x, im, 0.25));

    return {
      images: imgs.length,
      old_brightness: +lum(old.x).toFixed(6),
      new_brightness: +lum(neu.x).toFixed(6),
      ratio_old_over_new: +(lum(old.x) / Math.max(lum(neu.x), 1e-9)).toFixed(6),
      mean_abs_diff: +diff(old.x, neu.x).toFixed(6),
      old_order_dependence_mean_abs_diff: +diff(old.x, old2.x).toFixed(6),
      old_png: old.c.toDataURL('image/png'),
      new_png: neu.c.toDataURL('image/png'),
    };
  });

  if (result.old_png) {
    fs.writeFileSync(`${DIR}/dom-blend-old.png`, Buffer.from(result.old_png.split(',')[1], 'base64'));
    fs.writeFileSync(`${DIR}/dom-blend-new.png`, Buffer.from(result.new_png.split(',')[1], 'base64'));
    delete result.old_png; delete result.new_png;
  }

  const ok = !result.error
    && result.ratio_old_over_new > 0.60 && result.ratio_old_over_new < 0.78
    && result.mean_abs_diff > 0.003
    && result.old_order_dependence_mean_abs_diff > 0.001;

  await browser.close();
  console.log(JSON.stringify({
    verdict: ok ? 'PASS' : 'FAIL',
    expect: '旧写法亮度应≈新写法 0.69；旧写法换顺序颜色应改变（改回旧写法必须变红）',
    result,
    shots: [`${DIR}/dom-blend-old.png`, `${DIR}/dom-blend-new.png`],
  }, null, 2));
  if (!ok) process.exitCode = 1;
})().catch((e) => { console.error('PROBE_FAIL', e); process.exit(1); });
