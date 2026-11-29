/**
 * Gracia 完全离线验收：所有 .mint 流资源来自 127.0.0.1，人物 4DGS 出图 + 视角/时间双轴
 */
const { chromium } = require('C:/Users/boston/.workbuddy/binaries/node/workspace/node_modules/playwright');
const fs = require('fs');

const URL_ = 'http://127.0.0.1:5180/gracia/';
const OUT = 'D:/HBuilderProjects/web4D/verify';

(async () => {
  const browser = await chromium.launch({
    headless: false, channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist',
           '--autoplay-policy=no-user-gesture-required'],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const reqs = [], logs = [];
  page.on('request', r => reqs.push({ url: r.url(), type: r.resourceType() }));
  page.on('response', r => {
    const x = reqs.find(q => q.url === r.url() && !q.status);
    if (x) { x.status = r.status(); x.size = r.headers()['content-length']; }
  });
  page.on('requestfailed', r => {
    const x = reqs.find(q => q.url === r.url() && !q.status);
    if (x) x.status = 'FAIL ' + (r.failure()?.errorText || '');
  });
  page.on('console', m => logs.push(m.type() + ': ' + m.text().slice(0, 400)));
  page.on('pageerror', e => logs.push('pageerror: ' + String(e).slice(0, 400)));

  await page.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForTimeout(9000);
  await page.mouse.click(640, 400);
  await page.waitForTimeout(14000);
  await page.screenshot({ path: `${OUT}/gracia-offline-1.png` });

  const s1 = await page.evaluate(() => ({
    body: (document.body.innerText || '').slice(0, 400),
    canvases: Array.from(document.querySelectorAll('canvas')).map(c => [c.width, c.height]),
  }));

  await page.mouse.move(640, 400);
  await page.mouse.down();
  for (let i = 0; i < 18; i++) { await page.mouse.move(640 + i * 20, 400 + i * 2); await page.waitForTimeout(35); }
  await page.mouse.up();
  await page.waitForTimeout(3000);
  await page.screenshot({ path: `${OUT}/gracia-offline-orbit.png` });

  await page.waitForTimeout(8000);
  await page.screenshot({ path: `${OUT}/gracia-offline-time.png` });
  const s2 = await page.evaluate(() => (document.body.innerText || '').slice(0, 400));

  const external = reqs.filter(r => !r.url.startsWith('http://127.0.0.1:5180/gracia')
                                  && !r.url.startsWith('blob:') && !r.url.startsWith('data:'));
  const chunks = reqs.filter(r => r.url.includes('/chunks/') && r.url.includes('.bin'));
  const fails = reqs.filter(r => r.status === 404 || String(r.status).startsWith('FAIL'));

  fs.writeFileSync(`${OUT}/gracia-offline.json`, JSON.stringify({ s1, s2, reqs, logs, external, chunks }, null, 2));
  console.log('=== STATE ===\n' + JSON.stringify(s1, null, 2) + '\n[after] ' + s2);
  console.log('=== LOCAL CHUNKS (' + chunks.length + ') ===');
  for (const r of chunks) console.log(r.status, r.size, r.url.split('/').slice(-2).join('/'));
  console.log('=== EXTERNAL (' + external.length + ') ===');
  for (const r of external) console.log(r.status || '?', r.url.slice(0, 170));
  console.log('=== FAIL / 404 (' + fails.length + ') ===');
  for (const r of fails) console.log(r.status, r.url.slice(0, 170));
  console.log('=== ERRORS ===');
  console.log(logs.filter(l => /error|fail/i.test(l)).slice(-12).join('\n'));
  await browser.close();
})().catch(e => { console.error('FATAL', e); process.exit(1); });
