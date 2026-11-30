/**
 * SH 真值探针：hook 原厂 WASM 解码器，抓高清档（200w+sh2）逐点 SH 数组。
 * 做法：
 *   1) route 改写 /dv/api/v1/viewer 清单：wedding 的 plyPath 指向 200w+sh2_v2；
 *   2) route 注入 Be5bLcal.js，在 Gc() 入口保存 properties 对象引用；
 *   3) 轮询快照，直到 sh1to3Data 出现非零（parseSHData 在顶点解析之后执行，
 *      旧探针 hit>=4 会在 SH 未填充时就清掉定时器 —— 这里改为"等到非零"）。
 * 输出 verify/fixtures/4dv-sh-truth-wedding.json
 */
const { chromium } = require('playwright');
const fs = require('fs');

const URL_ = 'http://127.0.0.1:5180/dv/viewer/wedding?nowheel&lang=en&showdemo=4dv&autostart=1';
const JS_PATH = 'D:/HBuilderProjects/web4D/runtime/4dv/viewer/js/Be5bLcal.js';
const MANIFEST = 'D:/HBuilderProjects/web4D/runtime/4dv/api/v1/viewer-4dv.json';
const OUT = 'D:/HBuilderProjects/web4D/verify/fixtures/4dv-sh-truth-wedding.json';

const ANCHOR = 'async function Gc(e, x, { numSplats: t, is4D: a, shBands: n, elements: r }, s, o, i, c, A, d, l) {';

const HOOK = `
  try {
    globalThis.__4dvTruth = { t, a, n, obj: i };
    if (!globalThis.__4dvTimer) globalThis.__4dvTimer = setInterval(() => {
      const t0 = globalThis.__4dvTruth;
      const o = t0 && t0.obj;
      if (!o) return;
      const sh = o.sh1to3Data;
      // 等到 SH 数组出现且有非零量化值（scale word 为 f32，跳过 0 位）
      let ready = false;
      if (sh && sh.length > 8) {
        for (let k = 1; k < Math.min(sh.length, 4000); k++) {
          if (sh[k] !== 0) { ready = true; break; }
        }
      }
      const snap = {};
      for (const k of Object.keys(o)) {
        const v = o[k];
        if (v && ArrayBuffer.isView(v) && v.length > 1000) {
          try { snap[k] = { name: v.constructor.name, length: v.length,
                            head: Array.from(v.slice(0, 6000)).map(Number) }; } catch (e) {}
        }
      }
      globalThis.__4dvSnap = snap;
      globalThis.__4dvSnapReady = ready;
      globalThis.__4dvSnapMeta = { t: t0.t, a: t0.a, n: t0.n };
    }, 400);
  } catch (e) {}
`;

(async () => {
  const src = fs.readFileSync(JS_PATH, 'utf8');
  if (!src.includes(ANCHOR)) throw new Error('注入锚点未找到');
  const patched = src.replace(ANCHOR, ANCHOR + HOOK);

  const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  let swapped = false;
  for (const it of manifest.data.items) {
    if (it.config_name === 'wedding' && it.highPlyPath) {
      it.plyPath = it.highPlyPath;
      it.lowPlyPath = it.highPlyPath;
      swapped = true;
    }
  }
  if (!swapped) throw new Error('wedding 条目缺少 highPlyPath');
  const manifestBody = JSON.stringify(manifest);

  const browser = await chromium.launch({
    headless: false, channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist',
           '--autoplay-policy=no-user-gesture-required'],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const logs = [];
  page.on('console', (m) => logs.push(m.type() + ': ' + m.text().slice(0, 220)));
  page.on('pageerror', (e) => logs.push('pageerror: ' + String(e).slice(0, 300)));
  page.on('requestfailed', (r) => logs.push('reqfail: ' + r.url().slice(0, 160) + ' ' + (r.failure() || {}).errorText));
  page.on('response', (r) => {
    const u = r.url();
    if (/Be5bLcal|api\/v1\/viewer|viewer\/assets|\.js(\?|$)/.test(u)) {
      logs.push('resp ' + r.status() + ' ' + r.headers()['content-type'] + ' ' + u.slice(0, 160));
    }
  });

  let manifestHits = 0;
  await page.route(/\/api\/v1\/viewer(\/dv)?(\?|$)/, async (route) => {
    manifestHits++;
    await route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8', body: manifestBody });
  });
  await page.route('**/Be5bLcal.js*', (route) =>
    route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', body: patched }));

  await page.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForTimeout(8000);
  for (const l of logs.slice(-30)) console.log(l.slice(0, 200));
  const btn = page.locator('text=Interact').first();
  if (await btn.count()) {
    await btn.click({ timeout: 15000 }).catch((e) => console.log('[click-err]', e.message));
    console.log('[step] clicked Interact');
  }

  // 等 SH 非零就绪，最多 90s
  const collect = () => {
    if (globalThis.__4dvTruth) {
      return { meta: globalThis.__4dvSnapMeta, ready: !!globalThis.__4dvSnapReady, snap: globalThis.__4dvSnap || null };
    }
    return null;
  };
  let truth = null, from = '';
  for (let i = 0; i < 45; i++) {
    await page.waitForTimeout(2000);
    const r = await page.evaluate(collect);
    if (r && r.ready) { truth = r; from = 'main'; break; }
    if (r && r.snap && !truth) truth = r;
    for (const w of page.workers()) {
      try {
        const wr = await w.evaluate(collect);
        if (wr && wr.ready) { truth = wr; from = 'worker:' + w.url().slice(0, 80); break; }
        if (wr && wr.snap && !truth) truth = wr;
      } catch (e) { /* worker 可能已销毁 */ }
    }
    if (truth && truth.ready) break;
    if (i % 5 === 4) console.log(`[wait] ${(i + 1) * 2}s ready=${!!(truth && truth.ready)} snapKeys=${truth && truth.snap ? Object.keys(truth.snap).length : 0}`);
  }

  const summary = {
    manifestHits, from,
    meta: truth && truth.meta,
    ready: !!(truth && truth.ready),
    snapKeys: truth && truth.snap ? Object.keys(truth.snap) : [],
    hasSH: !!(truth && truth.snap && (truth.snap.sh1to3Data || truth.snap.sh4to7Data)),
  };
  console.log(JSON.stringify(summary, null, 2));
  fs.writeFileSync(OUT, JSON.stringify({ summary, truth, logs: logs.slice(-80) }, null, 2));
  console.log('saved:', OUT);

  await page.screenshot({ path: 'verify/4dv-hq-sh-truth.png' }).catch(() => {});
  await browser.close();
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
