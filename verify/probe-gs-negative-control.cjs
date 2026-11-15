/**
 * 阴性对照：把 RENDER_SOURCES 里的 gs 项移除后，
 *  1. 「4DGS 高斯渲染」按钮必须消失
 *  2. iframe 不挂载、主画布 canvas 必须恢复可见
 *  3. 主画布仍在绘制程序化渲染（非黑屏/非空白）
 *  4. 其余三种渲染源不受影响（可切到「真实视频矩阵」再切回）
 * 改回旧写法（重新加回 gs）本探针必须变红 —— 这才是锁住 P0 接线的判据。
 */
const { chromium } = require('C:/Users/boston/.workbuddy/binaries/node/workspace/node_modules/playwright');
const OUT = 'D:/HBuilderProjects/web4D/verify';
const URL_ = 'http://127.0.0.1:5180/player';

(async () => {
  const browser = await chromium.launch({
    headless: false, channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(2000);

  const state = () => page.evaluate(() => {
    const c = document.querySelector('.canvas-full');
    const inner = c?.querySelector('canvas');
    return {
      buttons: [...document.querySelectorAll('.glass.inline-flex button')].map(b => b.textContent.trim()),
      iframeCount: document.querySelectorAll('iframe').length,
      canvasVisibility: c ? getComputedStyle(c).visibility : null,
      webglCanvasBox: inner ? { w: inner.width, h: inner.height } : null,
      hasGsStatus: document.body.innerText.includes('4DGS 已就绪') ||
                   document.body.innerText.includes('4DGS 连接中'),
      hasViewSlider: !!document.querySelector('input[aria-label="4DGS 视角轴"]'),
    };
  });

  const a = await state();
  console.log('[after-remove-gs]', JSON.stringify(a));

  // 主画布必须真的在画：不能用 gl.readPixels（Three.js 未开 preserveDrawingBuffer，
  // 合成后缓冲区已清空，读数恒为 0 = 假红）。改为截屏取真实像素统计。
  await page.screenshot({ path: `${OUT}/player-gs-negative-control.png` });
  const canvasShot = `${OUT}/player-gs-negative-canvas.png`;
  await page.locator('.canvas-full').screenshot({ path: canvasShot });
  const sharp = require('C:/Users/boston/.workbuddy/binaries/node/workspace/node_modules/sharp');
  const { data, info } = await sharp(canvasShot).raw().toBuffer({ resolveWithObject: true });
  let lit = 0;
  for (let i = 0; i < data.length; i += info.channels) {
    if (data[i] + data[i + 1] + data[i + 2] > 60) lit++;
  }
  const pixels = { w: info.width, h: info.height,
    litRatio: +(lit / (info.width * info.height)).toFixed(4) };
  console.log('[canvas-pixels]', JSON.stringify(pixels));

  // 其余渲染源不受影响
  await page.getByRole('button', { name: '真实视频矩阵' }).click();
  await page.waitForTimeout(700);
  const b = await state();
  await page.getByRole('button', { name: '程序生成 4D' }).click();
  await page.waitForTimeout(700);
  const c2 = await state();

  const passes = {
    gsButtonGone: !a.buttons.some(x => x.includes('4DGS')),
    noIframe: a.iframeCount === 0,
    canvasVisible: a.canvasVisibility === 'visible' && !!a.webglCanvasBox,
    canvasDrawing: !!pixels && pixels.litRatio > 0.02,
    noGsChrome: !a.hasGsStatus && !a.hasViewSlider,
    otherSourcesOK: b.buttons.length === 3 && c2.buttons.length === 3,
  };
  console.log('[verdict]', JSON.stringify(passes));
  console.log('[buttons-after-switch]', JSON.stringify(b.buttons));

  await browser.close();
  process.exit(Object.values(passes).every(Boolean) ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
