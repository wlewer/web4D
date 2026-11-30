/**
 * 运行时取证：抓取 4DV 原厂 WASM 解码后的「真值」数组，用于校准自研解码器。
 * 不改磁盘上的任何文件 —— 只在本次浏览器会话里通过 route 注入一行 hook。
 */
const { chromium } = require('C:/Users/boston/.workbuddy/binaries/node/workspace/node_modules/playwright');
const fs = require('fs');

const NAME = process.argv[2] || 'wedding';
const URL_ = `http://127.0.0.1:5180/dv/viewer/${NAME}?nowheel&lang=en&showdemo=4dv`;
const JS_PATH = 'D:/HBuilderProjects/web4D/runtime/4dv/viewer/js/Be5bLcal.js';
const OUT = 'D:/HBuilderProjects/web4D/verify/fixtures/4dv-decode-truth.json';

const ANCHOR = 'async function Gc(e, x, { numSplats: t, is4D: a, shBands: n, elements: r }, s, o, i, c, A, d, l) {';

(async () => {
  const src = fs.readFileSync(JS_PATH, 'utf8');
  if (!src.includes(ANCHOR)) throw new Error('注入锚点未找到，原厂 JS 可能已更新');
  const patched = src.replace(ANCHOR, ANCHOR + `
  try {
    globalThis.__4dvTruth = { t, a, n, obj: i };
    if (!globalThis.__4dvTimer) globalThis.__4dvTimer = setInterval(() => {
      const o = globalThis.__4dvTruth && globalThis.__4dvTruth.obj;
      if (!o) return;
      const snap = {};
      let hit = 0;
      for (const k of Object.keys(o)) {
        const v = o[k];
        if (v && ArrayBuffer.isView(v) && v.length > 1000) {
          try { snap[k] = { name: v.constructor.name, length: v.length,
                            head: Array.from(v.slice(0, 6000)).map(Number) }; hit++; } catch(e) {}
        }
      }
      if (hit >= 4) { globalThis.__4dvSnap = snap; clearInterval(globalThis.__4dvTimer); }
    }, 25);
  } catch(e) {}`);
  console.log('[inject] anchor found, patched length', patched.length);

  const browser = await chromium.launch({
    headless: false, channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist',
           '--autoplay-policy=no-user-gesture-required'],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const logs = [];
  page.on('console', m => logs.push(m.type() + ': ' + m.text().slice(0, 220)));
  page.on('pageerror', e => logs.push('pageerror: ' + String(e).slice(0, 300)));

  await page.route('**/viewer/js/Be5bLcal.js', route => {
    route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', body: patched });
  });

  await page.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForTimeout(10000);
  const btn = page.locator('text=Interact').first();
  if (await btn.count()) {
    await btn.click({ timeout: 15000 }).catch(e => console.log('[click-err]', e.message));
    console.log('[step] clicked Interact');
  }
  await page.waitForTimeout(16000);

  // 主线程 + 所有 worker 都查一遍（原厂把 PLY 解码放在 blob worker 里）
  const collect = () => {
    const t = globalThis.__4dvTruth;
    const snap = globalThis.__4dvSnap || null;
    if (!t) return { found: false, snap };
    const dump = (a, k) => {
      if (!a) return null;
      let n = 0;
      try { n = a.length; } catch (e) { return { error: String(e) }; }
      let head = [];
      try { head = Array.from(a.slice(0, Math.min(24, n))).map(Number); }
      catch (e) { return { name: a.constructor.name, length: n, sliceError: String(e) }; }
      return { name: a.constructor.name, length: n, head, key: k };
    };
    const o = t.obj || {};
    return {
      found: true, numSplats: t.t, is4D: t.a, shBands: t.n, snap,
      keys: Object.keys(o),
      arrays: Object.fromEntries(Object.keys(o)
        .filter(k => o[k] && ArrayBuffer.isView(o[k]))
        .map(k => [k, dump(o[k], k)])),
    };
  };
  let truth = await page.evaluate(collect);
  const workers = page.workers();
  console.log('[workers]', workers.length, workers.map(w => w.url().slice(0, 100)));
  for (const w of workers) {
    try {
      const r = await w.evaluate(collect);
      if (r.snap && Object.keys(r.snap).length) { truth = r; console.log('[truth] SNAP found in worker'); }
      else if (r.found) { truth = r; console.log('[truth] found in worker'); }
    } catch (e) { console.log('[worker-eval-err]', String(e).slice(0, 120)); }
  }

  console.log('[truth] found =', truth.found, 'numSplats =', truth.numSplats,
              'is4D =', truth.is4D, 'keys =', (truth.keys || []).join(','));
  if (truth.snap) {
    console.log('=== DECODED SNAP (' + Object.keys(truth.snap).length + ' arrays) ===');
    for (const [k, v] of Object.entries(truth.snap)) {
      console.log(`  ${k.padEnd(22)} ${v.name} len=${v.length} head=${JSON.stringify(v.head.slice(0, 9))}`);
    }
  }
  if (truth.arrays) {
    for (const [k, v] of Object.entries(truth.arrays)) {
      console.log(`  ${k.padEnd(24)} ${v && v.name} len=${v && v.length} head=${JSON.stringify(v && v.head && v.head.slice(0, 9))}`);
    }
  }
  fs.writeFileSync(OUT, JSON.stringify({ truth, logs: logs.slice(-60) }, null, 2));
  console.log('saved:', OUT);
  console.log('=== ERRORS ===');
  console.log(logs.filter(l => /error|fail/i.test(l)).slice(-10).join('\n'));
  await browser.close();
})().catch(e => { console.error('FATAL', e); process.exit(1); });
