/**
 * 4DV 本地镜像渲染验收探针
 * 验证：全部业务资源来自 127.0.0.1、4DGS 分段解码、时间轴推进、画面出图
 */
const { chromium } = require('C:/Users/boston/.workbuddy/binaries/node/workspace/node_modules/playwright');
const fs = require('fs');

const URL_ = 'http://127.0.0.1:5180/dv/viewer/rocket?nowheel&lang=en&showdemo=4dv';
const OUT = 'D:/HBuilderProjects/web4D/verify';

(async () => {
  const browser = await chromium.launch({
    headless: false,
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist',
           '--autoplay-policy=no-user-gesture-required'],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const reqs = [];
  const logs = [];
  page.on('request', r => reqs.push({ url: r.url(), type: r.resourceType(), method: r.method() }));
  page.on('response', r => {
    const x = reqs.find(q => q.url === r.url() && !q.status);
    if (x) { x.status = r.status(); x.size = r.headers()['content-length']; }
  });
  page.on('requestfailed', r => {
    const x = reqs.find(q => q.url === r.url() && !q.status);
    if (x) x.status = 'FAIL ' + (r.failure()?.errorText || '');
  });
  page.on('console', m => logs.push(m.type() + ': ' + m.text().slice(0, 400)));
  page.on('pageerror', e => logs.push('pageerror: ' + String(e).slice(0, 500)));

  console.log('[step] goto', URL_);
  await page.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 90000 });

  // 等 4DGS 解码日志出现（最多 60s）
  try {
    await page.waitForFunction(() => document.querySelectorAll('canvas').length > 0,
                               { timeout: 60000 });
    console.log('[step] canvas appeared');
  } catch (e) { console.log('[warn] no canvas in 60s'); }

  await page.waitForTimeout(18000);
  await page.screenshot({ path: `${OUT}/runtime/4dv-t0.png` });
  console.log('[step] screenshot t0');

  // 尝试点击/键盘推进播放
  await page.mouse.click(720, 450);
  await page.waitForTimeout(6000);
  await page.screenshot({ path: `${OUT}/runtime/4dv-t6.png` });

  const state = await page.evaluate(() => ({
    title: document.title,
    webgpu: typeof navigator.gpu !== 'undefined',
    canvases: Array.from(document.querySelectorAll('canvas')).map(c => ({ w: c.width, h: c.height })),
    bodyText: (document.body.innerText || '').slice(0, 800),
    video: Array.from(document.querySelectorAll('video')).map(v => ({ t: v.currentTime, d: v.duration })),
  }));

  const external = reqs.filter(r => !r.url.startsWith('http://127.0.0.1:5180/dv')
                                  && !r.url.startsWith('blob:') && !r.url.startsWith('data:'));
  const ply = reqs.filter(r => r.url.includes('.c.ply'));
  const wasm = reqs.filter(r => r.url.includes('.wasm'));
  const decodeLogs = logs.filter(l => /updateTexture|temporalTree|updateDataCycle|loadTimeline/.test(l));

  fs.writeFileSync(`${OUT}/runtime/4dv-network.json`,
    JSON.stringify({ state, reqs, logs, external, ply, wasm, decodeLogs }, null, 2));

  console.log('=== STATE ===\n' + JSON.stringify(state, null, 2));
  console.log('=== PLY SEGMENTS (' + ply.length + ') ===');
  for (const r of ply) console.log(`${r.status} ${String(r.size || '').padStart(10)} ${r.url}`);
  console.log('=== WASM (' + wasm.length + ') ===');
  for (const r of wasm) console.log(`${r.status} ${r.url}`);
  console.log('=== EXTERNAL REQUESTS (' + external.length + ') ===');
  for (const r of external.slice(0, 25)) console.log(`${r.status || '?'} ${r.url.slice(0, 160)}`);
  console.log('=== 404 / FAIL ===');
  for (const r of reqs.filter(r => r.status === 404 || String(r.status).startsWith('FAIL')))
    console.log(`${r.status} ${r.url.slice(0, 180)}`);
  console.log('=== DECODE LOGS (' + decodeLogs.length + ', last 12) ===');
  console.log(decodeLogs.slice(-12).join('\n'));
  console.log('=== ERRORS ===');
  console.log(logs.filter(l => /error|pageerror|fail/i.test(l)).slice(-20).join('\n'));

  await browser.close();
})().catch(e => { console.error('FATAL', e); process.exit(1); });
