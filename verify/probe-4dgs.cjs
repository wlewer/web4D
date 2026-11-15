const { chromium } = require('C:/Users/boston/.workbuddy/binaries/node/workspace/node_modules/playwright');

const MODEL = process.argv[2] || 'http://127.0.0.1:3000/models/web4d-4dgs.onnx';
const TAG = process.argv[3] || 'trig';

(async () => {
  const browser = await chromium.launch({
    headless: false,
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist']
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  // Chrome/Dawn 不允许同一 GPUAdapter 多次 requestDevice。
  // 缓存首次创建的 device，让 App 与 ORT WebGPU EP 共享同一个（无需改 vendor 源码）。
  await page.addInitScript(() => {
    if (typeof GPUAdapter === 'undefined') return;
    const proto = GPUAdapter.prototype;
    const orig = proto.requestDevice;
    const cache = new WeakMap();
    proto.requestDevice = async function (descriptor) {
      if (cache.has(this)) return cache.get(this);
      const dev = await orig.call(this, descriptor);
      cache.set(this, dev);
      return dev;
    };
  });
  const logs = [];
  page.on('console', m => logs.push(m.type() + ': ' + m.text()));
  page.on('pageerror', e => logs.push('pageerror: ' + String(e)));
  page.on('requestfailed', r => logs.push('reqfail: ' + r.url() + ' ' + (r.failure()?.errorText || '')));
  page.on('dialog', async d => { logs.push('dialog: ' + d.message().slice(0, 300)); await d.dismiss(); });

  await page.goto('http://127.0.0.1:3000/demo/simple/index.html', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.gaussianApp, { timeout: 60000 });
  console.log('[step] app initialized');

  const loadResult = await page.evaluate(async (model) => {
    try {
      await window.gaussianApp.loadONNXModel(model, 'web4D-4DGS', false);
      return { ok: true, models: window.gaussianApp.getModels() };
    } catch (e) {
      return { ok: false, error: String(e && e.stack || e) };
    }
  }, MODEL);
  console.log('[step] load:', JSON.stringify(loadResult));

  // 把相机从「贴脸」位置拉远，便于看到完整 4D 结构
  const camResult = await page.evaluate(() => {
    const app = window.gaussianApp;
    const cm = app.getCameraManager ? app.getCameraManager() : app.cameraManager;
    if (!cm || !cm.setCameraPosition) return { ok: false, keys: cm ? Object.keys(cm) : [] };
    cm.setCameraPosition([0, 1.2, 4.2]);
    return { ok: true };
  });
  console.log('[step] camera:', JSON.stringify(camResult));

  await page.waitForTimeout(4000);
  const s1 = await page.evaluate(() => ({
    models: window.gaussianApp.getModels(),
    fps: document.getElementById('fps')?.textContent,
    points: document.getElementById('pointCount')?.textContent,
    stats: window.gaussianApp.getDynamicPerformanceStats?.()
  }));
  console.log('[step] state:', JSON.stringify(s1));
  await page.screenshot({ path: `D:/HBuilderProjects/web4D/verify/4dgs-${TAG}-t0.png` });

  // 推进时间轴，验证 4D 时间演化
  await page.evaluate(() => {
    window.setAnimationTime?.(0.25);
    window.gaussianApp.setDynamicAnimationTime(0.25);
  });
  await page.waitForTimeout(1800);
  await page.screenshot({ path: `D:/HBuilderProjects/web4D/verify/4dgs-${TAG}-t025.png` });

  await page.evaluate(() => window.gaussianApp.setDynamicAnimationTime(0.5));
  await page.waitForTimeout(1800);
  await page.screenshot({ path: `D:/HBuilderProjects/web4D/verify/4dgs-${TAG}-t05.png` });

  // 拖拽视角，验证自由视角
  await page.mouse.move(640, 400);
  await page.mouse.down();
  await page.mouse.move(880, 330, { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `D:/HBuilderProjects/web4D/verify/4dgs-${TAG}-orbit.png` });

  // 多档拉远相机，定位「色块糊屏」是尺度问题还是相机距离问题
  for (let i = 1; i <= 3; i++) {
    await page.mouse.move(500, 400);
    await page.mouse.wheel(0, 350);
    await page.waitForTimeout(700);
    await page.screenshot({ path: `D:/HBuilderProjects/web4D/verify/4dgs-${TAG}-zoom${i}.png` });
  }

  console.log('=== LOGS (last 80) ===');
  console.log(logs.slice(-80).join('\n'));
  await browser.close();
})();
