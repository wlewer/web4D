/**
 * 通用站点运行时网络取证探针
 * 用法: node probe-site.cjs <URL> <TAG>
 * 输出: verify/<TAG>-network.json, verify/<TAG>-live.png
 */
const { chromium } = require('C:/Users/boston/.workbuddy/binaries/node/workspace/node_modules/playwright');
const fs = require('fs');

const URL = process.argv[2] || 'https://demo.gracia.ai/playcanvas.html';
const TAG = process.argv[3] || 'gracia';
const OUT = 'D:/HBuilderProjects/web4D/verify';
const WAIT = Number(process.argv[4] || 20000);

(async () => {
  const browser = await chromium.launch({
    headless: false,
    channel: 'chrome',
    args: [
      '--enable-unsafe-webgpu',
      '--ignore-gpu-blocklist',
      '--autoplay-policy=no-user-gesture-required',
      '--disable-features=WebGPUExperimentalFeatures',
    ],
  });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();

  const requests = new Map();
  const logs = [];
  page.on('request', (r) => {
    const u = r.url();
    requests.set(u, {
      url: u,
      method: r.method(),
      type: r.resourceType(),
      headers: r.headers(),
      postData: (r.postData() || '').slice(0, 400),
      status: null,
      respHeaders: null,
      size: null,
    });
  });
  page.on('response', (r) => {
    const rec = requests.get(r.url());
    if (!rec) return;
    rec.status = r.status();
    rec.respHeaders = r.headers();
    rec.size = r.headers()['content-length'] || null;
  });
  page.on('requestfailed', (r) => {
    const rec = requests.get(r.url());
    if (rec) rec.failure = r.failure()?.errorText;
  });
  page.on('console', (m) => logs.push(m.type() + ': ' + m.text().slice(0, 500)));
  page.on('pageerror', (e) => logs.push('pageerror: ' + String(e).slice(0, 600)));

  console.log('[step] goto', URL);
  try {
    await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
  } catch (e) {
    console.log('[goto-error]', String(e).slice(0, 300));
  }
  await page.waitForTimeout(6000);

  // 用户手势：很多体积视频播放器要求手势后才 start streaming
  try { await page.mouse.click(720, 450); } catch (e) { /* ignore */ }
  console.log('[step] clicked, waiting', WAIT, 'ms');
  await page.waitForTimeout(WAIT);

  const state = await page.evaluate(() => ({
    title: document.title,
    webgpu: typeof navigator.gpu !== 'undefined',
    bodyText: (document.body.innerText || '').slice(0, 1200),
    canvases: Array.from(document.querySelectorAll('canvas')).map(c => ({ w: c.width, h: c.height })),
    globals: {
      GraciaPlayer: typeof window.GraciaPlayer,
      GraciaSplats: typeof window.GraciaSplats,
      GraciaModule: typeof window.GraciaModule,
    },
  })).catch(e => ({ error: String(e) }));

  await page.screenshot({ path: `${OUT}/${TAG}-live.png` }).catch(e => console.log('[shot-error]', e.message));

  const all = Array.from(requests.values());
  // 数据类请求（排除常规静态资源）
  const data = all.filter(r => !/\.(js|mjs|css|woff2?|ttf|otf|png|jpg|jpeg|webp|svg|ico)(\?|$)/i.test(r.url) && !/googletagmanager|sentry|posthog|analytics/i.test(r.url));
  fs.writeFileSync(`${OUT}/${TAG}-network.json`, JSON.stringify({ state, all, logs }, null, 2));

  console.log('=== STATE ===');
  console.log(JSON.stringify(state, null, 2).slice(0, 2000));
  console.log('=== DATA REQUESTS (' + data.length + ') ===');
  for (const r of data) console.log(`${r.status || 'FAIL'} ${r.method} ${(r.size || '?').toString().padStart(10)} ${r.type.padEnd(10)} ${r.url.slice(0, 220)}`);
  console.log('=== ALL REQUESTS (' + all.length + ') ===');
  for (const r of all) console.log(`${r.status || 'FAIL'} ${(r.size || '?').toString().padStart(10)} ${r.url.slice(0, 200)}`);
  console.log('=== LOGS (last 40) ===');
  console.log(logs.slice(-40).join('\n'));
  console.log('=== TOKEN HEADERS ===');
  for (const r of all) {
    const t = r.headers && (r.headers['x-view-token'] || r.headers['authorization']);
    if (t) console.log(r.url.slice(0, 160), '->', String(t).slice(0, 80));
  }

  await browser.close();
})().catch(e => { console.error('FATAL', e); process.exit(1); });
