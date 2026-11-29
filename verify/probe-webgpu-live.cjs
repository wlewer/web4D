// 真机 WebGPU 可用性 + 当前画质基线截图。
// 与 probe-gs-hq-rocket.cjs 不同：本探针 headless:false，要求真实 GPU 适配器；
// 采集 adapter 信息、shader-f16、引擎 SH 阶数日志，并对 hq/cat 各截一张图。
const { chromium } = require('playwright');

(async () => {
  const out = { gpu: {}, logs: [], errors: [], shots: [] };
  const browser = await chromium.launch({
    headless: false, channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('console', (m) => {
    const t = m.text();
    if (/SH degree|DynamicPointCloud|adapter|WebGPU|format|num_points|gaussian/i.test(t)) out.logs.push(t.slice(0, 240));
    if (m.type() === 'error') out.errors.push(t.slice(0, 240));
  });

  await page.goto('http://127.0.0.1:5180/engine/', { waitUntil: 'domcontentloaded', timeout: 45000 });
  out.gpu = await page.evaluate(async () => {
    const r = { hasGpu: !!navigator.gpu, adapter: null, features: [], error: null };
    if (!navigator.gpu) return r;
    try {
      const a = await navigator.gpu.requestAdapter();
      if (!a) { r.error = 'requestAdapter() -> null'; return r; }
      r.adapter = {
        vendor: a.info?.vendor ?? '',
        architecture: a.info?.architecture ?? '',
        device: a.info?.device ?? '',
        description: a.info?.description ?? '',
      };
      r.features = [...a.features].sort();
      r.limits = {
        maxTextureDim2D: a.limits?.maxTextureDimension2D,
        maxBufferSize: a.limits?.maxBufferSize,
      };
    } catch (e) { r.error = String(e); }
    return r;
  });

  for (const model of ['hq', 'cat']) {
    await page.goto(`http://127.0.0.1:5180/engine/?model=${model}`, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForTimeout(12000);
    const info = await page.evaluate(() => {
      const c = document.querySelector('canvas');
      const dbg = globalThis.__web4dDebug || null;
      return {
        canvas: c ? { w: c.width, h: c.height } : null,
        debug: dbg,
        title: document.title,
      };
    });
    const path = `verify/live-${model}-baseline.png`;
    await page.screenshot({ path }).catch(() => {});
    out.shots.push({ model, path, ...info });
  }

  console.log(JSON.stringify(out, null, 2));
  await browser.close();
})();
