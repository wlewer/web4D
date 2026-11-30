/**
 * SH 真值探针（走 :3002 原厂镜像，demo 可正常装载）。
 * 前置：100w+sh0_v2 两段已被临时替换为 200w+sh2_v2 同名文件（见 swap 脚本）。
 * 输出 verify/fixtures/4dv-sh-truth-wedding.json
 */
const { chromium } = require('playwright');
const fs = require('fs');

const JS_PATH = 'D:/HBuilderProjects/web4D/runtime/4dv/viewer/js/Be5bLcal.js';
const URL_ = process.env.PROBE_URL || 'http://127.0.0.1:3002/viewer/wedding?nowheel&lang=en&showdemo=4dv&autostart=1';
const OUT = 'D:/HBuilderProjects/web4D/verify/fixtures/4dv-sh-truth-wedding.json';
const ANCHOR = 'async function Gc(e, x, { numSplats: t, is4D: a, shBands: n, elements: r }, s, o, i, c, A, d, l) {';

const HOOK = `
  try {
    globalThis.__4dvTruth = { t, a, n };
    if (!globalThis.__shWrapTimer) globalThis.__shWrapTimer = setInterval(() => {
      try {
        if (!G0 || G0.__shWrapped) return;
        G0.__shWrapped = true;
        const orig = G0.parseSHData.bind(G0);
        G0.parseSHData = function (Q, I, v, a1, a2, a3, a4) {
          const r = orig(Q, I, v, a1, a2, a3, a4);
          try {
            globalThis.__shCalls = globalThis.__shCalls || [];
            if (globalThis.__shCalls.length < 2 && I === 0 && v >= 400) {
              globalThis.__shCalls.push({
                I, v, bands: n,
                raw: Array.from(Q.slice(0, 24 * 400)).map(Number),
                o1: a1 ? Array.from(a1.slice(0, 4 * 400)).map(Number) : null,
                o2: a2 ? Array.from(a2.slice(0, 4 * 400)).map(Number) : null,
                o3: a3 ? Array.from(a3.slice(0, 4 * 400)).map(Number) : null,
              });
              globalThis.__shDone = true;
            }
          } catch (e) {}
          return r;
        };
      } catch (e) {}
    }, 50);
  } catch (e) {}
`;

(async () => {
  const src = fs.readFileSync(JS_PATH, 'utf8');
  if (!src.includes(ANCHOR)) throw new Error('注入锚点未找到');
  const patched = src.replace(ANCHOR, ANCHOR + HOOK);

  const browser = await chromium.launch({ headless: false, channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const logs = [];
  page.on('console', (m) => logs.push(m.type() + ': ' + m.text().slice(0, 160)));
  page.on('pageerror', (e) => logs.push('pageerror: ' + String(e).slice(0, 160)));

  await page.route(/\/Be5bLcal\.js/, (route) =>
    route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', body: patched }));

  await page.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(8000);
  const btn = page.locator('text=Interact').first();
  if (await btn.count()) { await btn.click({ timeout: 10000 }).catch(() => {}); console.log('[click] Interact'); }

  const collect = () => (globalThis.__shDone
    ? { meta: globalThis.__4dvTruth, calls: globalThis.__shCalls || [] } : null);
  let truth = null, from = '';
  for (let i = 0; i < 40; i++) {
    await page.waitForTimeout(2500);
    const r = await page.evaluate(collect);
    if (r && r.calls.length) { truth = r; from = 'main'; break; }
    for (const w of page.workers()) {
      try {
        const wr = await w.evaluate(collect);
        if (wr && wr.calls.length) { truth = wr; from = 'worker#' + w.url().slice(0, 40); break; }
      } catch (e) {}
    }
    if (truth) break;
    if (i % 4 === 3) console.log(`[wait] ${(i + 1) * 2.5}s`);
  }

  const summary = {
    from, url: URL_, meta: truth && truth.meta,
    calls: truth ? truth.calls.map((c) => ({ I: c.I, v: c.v, bands: c.bands, rawLen: c.raw.length })) : [],
    hasSH: !!(truth && truth.calls.length && truth.calls[0].o1),
  };
  console.log(JSON.stringify(summary, null, 2));
  fs.writeFileSync(OUT, JSON.stringify({ summary, truth, logs: logs.slice(-150) }, null, 2));
  console.log('saved:', OUT);
  await page.screenshot({ path: 'verify/4dv-sh-truth.png' }).catch(() => {});
  await browser.close();
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
