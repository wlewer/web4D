/**
 * 作品墙 Gracia 卡片音频取证：逐个打开 5 个 Gracia 卡片，抓 audio.wav 请求与
 * <audio> 元素的实际播放状态（currentTime / paused），确认「有音频的作品不是无声动作」。
 *
 * 前置：5180 已启动（node tools/dev-server.mjs --no-open）
 * 用法：NODE_PATH=/d/HBuilderProjects/web3D/node_modules node verify/probe_wall_gracia_audio.cjs
 */
const { chromium } = require('C:/Users/boston/.workbuddy/binaries/node/workspace/node_modules/playwright');
const fs = require('fs');

const HOST = 'http://127.0.0.1:5180';
const OUT = 'D:/HBuilderProjects/web4D/verify/out/wall-gracia-audio';
fs.mkdirSync(OUT, { recursive: true });

(async () => {
  const browser = await chromium.launch({
    headless: false, channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist',
           '--autoplay-policy=no-user-gesture-required'],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const report = { url: HOST + '/', cards: [], notes: [] };

  await page.goto(HOST + '/', { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForTimeout(2500);

  // 找「4DGS 作品墙」入口（侧栏外链或路由）
  const nav = await page.locator('a[href*="wall"], a[href*="#wall"]').all();
  report.notes.push('nav candidates: ' + nav.length);

  // 直接走作品墙路由（若侧栏是 hash 直达则用 /engine/assets-lab.html#wall）
  const candidates = [HOST + '/wall', HOST + '/engine/assets-lab.html#wall'];
  let landed = '';
  for (const u of candidates) {
    try {
      const r = await page.goto(u, { waitUntil: 'domcontentloaded', timeout: 60000 });
      if (r && r.ok()) { landed = u; break; }
    } catch (e) { report.notes.push('goto failed ' + u + ': ' + String(e).slice(0, 120)); }
  }
  report.landed = landed;
  await page.waitForTimeout(6000);

  // 抓卡片
  const cards = await page.evaluate(() => {
    const out = [];
    document.querySelectorAll('button[title]').forEach((b) => {
      const t = b.getAttribute('title') || '';
      if (/私有流|原厂|mint v6|PlayCanvas/.test(t)) out.push({ title: t, text: (b.innerText || '').trim().slice(0, 80) });
    });
    return out;
  });
  report.cardsFound = cards;
  report.notes.push('card count: ' + cards.length);

  // 逐个点击 Gracia 卡片（按名称匹配）
  const names = ['Singer', 'Juggler', 'Doctor', 'Cycling', 'Fashion'];
  for (const name of names) {
    const reqs = [], errors = [];
    const onReq = (r) => reqs.push(r.url());
    const onErr = (e) => errors.push(String(e).slice(0, 200));
    page.on('request', onReq);
    page.on('pageerror', onErr);

    const btn = page.getByRole('button', { name: new RegExp(name, 'i') }).first();
    const existed = await btn.count();
    if (!existed) {
      report.cards.push({ name, skipped: true, reason: '按钮未找到' });
      page.off('request', onReq); page.off('pageerror', onErr);
      continue;
    }
    await btn.click({ timeout: 10000 }).catch((e) => errors.push('click: ' + String(e).slice(0, 150)));
    await page.waitForTimeout(6500);

    // 进入 iframe 抓 audio 元素状态
    let frames = [];
    for (const f of page.frames()) {
      try {
        const st = await f.evaluate(() => {
          const as = Array.from(document.querySelectorAll('audio'));
          return as.map((a) => ({
            src: (a.currentSrc || a.src || '').split('/').slice(-2).join('/'),
            currentTime: Number((a.currentTime || 0).toFixed(2)),
            duration: Number((a.duration || 0).toFixed(2)),
            paused: a.paused, muted: a.muted, volume: a.volume,
            readyState: a.readyState,
          }));
        });
        if (st.length) frames.push({ url: f.url().slice(0, 150), audio: st });
      } catch (e) { /* cross-frame race */ }
    }

    const audioReqs = reqs.filter((u) => /\.wav|\.mp3|audio/i.test(u));
    report.cards.push({
      name,
      audioRequests: audioReqs.map((u) => u.slice(0, 160)),
      frames,
      errors: errors.slice(0, 4),
      verdict: audioReqs.length || frames.some((f) => f.audio.length) ? 'HAS_AUDIO' : 'NO_AUDIO',
    });
    page.off('request', onReq); page.off('pageerror', onErr);

    // 关闭详情（返回作品墙）
    const close = page.getByRole('button', { name: /返回作品墙/ }).first();
    if (await close.count()) await close.click().catch(() => {});
    await page.waitForTimeout(900);
  }

  await page.screenshot({ path: `${OUT}/wall.png` });
  fs.writeFileSync(`${OUT}/report.json`, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  await browser.close();
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
