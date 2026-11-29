/**
 * 4DV 本地镜像：进入 Interact 交互模式，验证真 3D 高斯（视角轴 + 时间轴）
 */
const { chromium } = require('C:/Users/boston/.workbuddy/binaries/node/workspace/node_modules/playwright');
const fs = require('fs');

const NAME = process.argv[2] || 'rocket';
const URL_ = `http://127.0.0.1:5180/dv/viewer/${NAME}?nowheel&lang=en&showdemo=4dv`;
const TAG = process.argv[3] || `4dv-${NAME}`;
const OUT = 'D:/HBuilderProjects/web4D/verify';

(async () => {
  const browser = await chromium.launch({
    headless: false, channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist',
           '--autoplay-policy=no-user-gesture-required'],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const logs = [];
  const reqs = [];
  page.on('console', m => logs.push(m.type() + ': ' + m.text().slice(0, 400)));
  page.on('pageerror', e => logs.push('pageerror: ' + String(e).slice(0, 500)));
  page.on('request', r => reqs.push(r.url()));

  await page.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForTimeout(12000);

  // 找到并点击 Interact
  const btn = page.locator('text=Interact').first();
  const hasBtn = await btn.count();
  console.log('[step] Interact candidates:', hasBtn);
  if (hasBtn) {
    await btn.click({ timeout: 15000 }).catch(e => console.log('[click-err]', e.message));
    console.log('[step] clicked Interact');
  }
  await page.waitForTimeout(16000);
  await page.screenshot({ path: `${OUT}/${TAG}-1.png` });

  const s1 = await page.evaluate(() => ({
    body: (document.body.innerText || '').slice(0, 600),
    canvases: Array.from(document.querySelectorAll('canvas')).map(c => ({ w: c.width, h: c.height })),
    videos: Array.from(document.querySelectorAll('video')).map(v => ({ t: +v.currentTime.toFixed(2), d: +v.duration.toFixed(2), paused: v.paused })),
  }));
  console.log('[state-1]', JSON.stringify(s1));

  // 拖拽旋转视角
  await page.mouse.move(720, 450);
  await page.mouse.down();
  for (let i = 0; i < 20; i++) { await page.mouse.move(720 + i * 18, 450 + i * 3); await page.waitForTimeout(35); }
  await page.mouse.up();
  await page.waitForTimeout(3500);
  await page.screenshot({ path: `${OUT}/${TAG}-orbit.png` });

  // 时间推进
  await page.waitForTimeout(9000);
  await page.screenshot({ path: `${OUT}/${TAG}-time.png` });

  const s2 = await page.evaluate(() => ({
    body: (document.body.innerText || '').slice(0, 600),
    videos: Array.from(document.querySelectorAll('video')).map(v => ({ t: +v.currentTime.toFixed(2), d: +v.duration.toFixed(2), paused: v.paused })),
  }));
  console.log('[state-2]', JSON.stringify(s2));

  const decode = logs.filter(l => /updateTexture|temporalTree|updateDataCycle|loadTimeline|FPS|fps|splat/i.test(l));
  const ply = reqs.filter(u => u.includes('.c.ply'));
  fs.writeFileSync(`${OUT}/${TAG}-interact.json`, JSON.stringify({ s1, s2, logs, ply, decode }, null, 2));
  console.log('=== PLY (' + ply.length + ') ===');
  console.log(ply.map(u => u.split('/').pop()).join(', '));
  console.log('=== DECODE (' + decode.length + ') last 15 ===');
  console.log(decode.slice(-15).join('\n'));
  console.log('=== ERRORS ===');
  console.log(logs.filter(l => /error|fail/i.test(l)).slice(-12).join('\n'));
  await browser.close();
})().catch(e => { console.error('FATAL', e); process.exit(1); });
