const { chromium } = require('playwright');

const OUT = 'verify';
const HOST = 'http://127.0.0.1:5180/player';

const SOURCES = [
  { btn: '4DV 婚礼（真实）', name: 'dv-wedding', srcInc: 'viewer/wedding', wait: 16000 },
  { btn: '4DV 火箭（真实）', name: 'dv-rocket', srcInc: 'viewer/rocket', wait: 16000 },
  { btn: 'Gracia 时装（真实）', name: 'gracia-fashion', srcInc: '3003', wait: 12000 },
  { btn: '自研 4DGS 引擎', name: 'gs', srcInc: '3001', wait: 12000 },
];

(async () => {
  const browser = await chromium.launch({
    headless: true, channel: 'chrome',
    args: [
      '--enable-unsafe-webgpu',
      '--ignore-gpu-blocklist',
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-features=Vulkan',
    ],
  });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errs = [], r404 = [], external = [];
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const s = m.text();
    if (/api\//.test(s) || /AxiosError/.test(s)) return; // 已知前端兜底噪音
    if (/404/.test(s)) { r404.push(s.slice(0, 120)); return; }
    errs.push(s.slice(0, 240));
  });
  page.on('requestfailed', (r) => {
    const u = r.url();
    try { if (new URL(u).hostname !== '127.0.0.1') external.push(u); } catch {}
  });
  page.on('response', (r) => {
    // 单入口后后端 API 经 :5180 的 /api 代理；业务 404 不算「资源缺失」
    if (r.status() === 404 && !r.url().includes('/api/')) {
      const h = new URL(r.url()).hostname;
      if (h === '127.0.0.1') r404.push(r.url().slice(0, 120));
    }
  });

  const results = [];
  await page.goto(HOST, { waitUntil: 'networkidle' });
  await page.waitForSelector('button');
  await page.screenshot({ path: `${OUT}/player-vendor-home.png` });

  // 1) 三个真实源按钮必须存在
  for (const s of SOURCES) {
    const exists = await page.$(`button:has-text("${s.btn}")`);
    results.push({ step: `button:${s.name}`, ok: !!exists });
  }

  // 2) 逐个点击真实源，校验 iframe + 截图
  for (const s of SOURCES) {
    await page.click(`button:has-text("${s.btn}")`);
    await page.waitForTimeout(1500);
    const frame = await page.$(`iframe[src*="${s.srcInc}"]`);
    await page.waitForTimeout(s.wait);
    await page.screenshot({ path: `${OUT}/player-vendor-${s.name}.png` });
    results.push({
      step: `embed:${s.name}`,
      iframe: !!frame,
      src: frame ? await frame.getAttribute('src') : null,
    });
  }

  console.log('RESULTS=' + JSON.stringify(results, null, 2));
  console.log('consoleErrors=' + errs.length);
  console.log('notFound404=' + r404.length);
  console.log('externalRequests=' + external.length);
  if (r404.length) console.log('  404:' + JSON.stringify(r404.slice(0, 8)));
  if (external.length) console.log('  ext:' + JSON.stringify(external.slice(0, 8)));
  if (errs.length) console.log('  err:' + JSON.stringify(errs.slice(0, 8)));
  await browser.close();
})().catch((e) => { console.error('PROBE_FAIL', e); process.exit(2); });
