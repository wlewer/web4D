/* :3001 接线取证：.4dgs 转出的 ONNX + motion.bin 经 ?asset= 宿主注入被加载。
 * 无头浏览器通常没有可用 WebGPU（软件渲染也可能失败），本探针只裁决「接线层」：
 * URL 解析、两个资产请求、页面无 JS 崩溃、状态行文本。不把黑屏当渲染结论。
 */
const { chromium } = require('playwright');

const URL = process.env.PROBE_URL ||
  'http://127.0.0.1:5180/engine/?asset=/models/from-4dgs-demo.onnx&motion=/models/from-4dgs-demo.motion.bin&duration=5&name=from-4dgs-demo';
const SHOT = 'D:/HBuilderProjects/web4D/verify/out/to_onnx_check/viewer-from-4dgs.png';

(async () => {
  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-webgpu',
           '--enable-features=Vulkan', '--use-angle=swiftshader', '--use-gl=angle',
           '--disable-vulkan-surface'],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  const hits = {};
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 220)); });
  page.on('pageerror', (e) => errors.push('PAGEERROR ' + String(e.message).slice(0, 220)));
  page.on('response', (r) => {
    let path;
    try { path = new URL(r.url()).pathname; } catch { return; }
    if (path.endsWith('.onnx') || path.endsWith('.motion.bin')) hits[path] = r.status();
  });

  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(9000);
  const state = await page.evaluate(() => ({
    hasWebGPU: !!navigator.gpu,
    text: document.body.innerText.slice(0, 900),
  }));
  await page.screenshot({ path: SHOT });
  await browser.close();
  console.log(JSON.stringify({
    url: URL, assetResponses: hits, errors: errors.slice(0, 12), state, screenshot: SHOT,
    note: '无头环境 WebGPU 可用性有限；仅以 assetResponses/无 JS 崩溃裁决接线层',
  }, null, 2));
})().catch((e) => { console.error('PROBE_FAIL', e); process.exit(1); });
