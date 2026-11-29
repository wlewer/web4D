/**
 * Gracia store「Stream in 2D」链路取证（只读）
 *
 * 目的：点开作品的 2D 流式播放，抓到
 *   1) 播放器页面 URL（含哪些参数）
 *   2) 拉流前调用的凭据接口与请求头（X-VIEW-TOKEN / Authorization 等）
 *   3) 首个 chunk 请求的状态码与响应头（证明「公开可播」到哪一层）
 * 不下载完整资产：block 掉入流量体，只留头部信息。
 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const OUT = path.resolve(__dirname, 'out/gracia-store');
const ITEM = process.argv[2] || 'https://gracia.ai/store/creator/content/bad37769-874b-4f8f-80d1-a2f287496126';

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  });

  const rec = [];
  const watch = (p, tag) => {
    p.on('request', (req) => {
      const u = req.url();
      if (!/gracia\.ai/.test(u)) return;
      const h = req.headers();
      const keep = {};
      for (const k of Object.keys(h)) if (/token|key|auth/i.test(k)) keep[k] = h[k];
      rec.push({ tag, t: Date.now(), method: req.method(), url: u, headers: keep });
    });
    p.on('response', async (res) => {
      const u = res.url();
      if (!/gracia\.ai/.test(u)) return;
      const ct = (res.headers()['content-type'] || '').split(';')[0];
      const r = { tag, t: Date.now(), status: res.status(), ct, url: u };
      if (/json/.test(ct) && /token|streaming|content|session|view/i.test(u)) {
        try { r.body = (await res.body()).toString('utf8').slice(0, 600); } catch {}
      }
      rec.push(r);
    });
  };

  const page = await ctx.newPage();
  watch(page, 'item');

  // 拦掉大流量：只允许头部到达
  await ctx.route('**/streaming-storage.gracia.ai/**', async (route) => {
    const h = route.request().headers();
    rec.push({ tag: 'storage', method: 'GET(head)', url: route.request().url(), headers: { ...(h.range ? { range: h.range } : {}), ...(h['x-view-token'] ? { 'x-view-token': h['x-view-token'] } : {}) } });
    try {
      const resp = await route.fetch({ maxRedirects: 0, headers: { ...h, Range: 'bytes=0-63' } });
      rec.push({ tag: 'storage', status: resp.status(), ct: resp.headers()['content-type'], len: resp.headers()['content-length'], url: route.request().url() });
      await route.fulfill({ status: resp.status(), headers: resp.headers(), body: Buffer.from('') });
    } catch (e) {
      rec.push({ tag: 'storage', err: String(e).slice(0, 160), url: route.request().url() });
      await route.abort();
    }
  });

  // 新标签页可能是播放器
  let playerPage = null;
  ctx.on('page', (p) => { playerPage = p; watch(p, 'player'); });

  await page.goto(ITEM, { waitUntil: 'networkidle', timeout: 90000 });
  await page.waitForTimeout(3000);
  // 关 cookie 条
  await page.getByRole('button', { name: /that's ok/i }).click({ timeout: 3000 }).catch(() => {});

  const btns = await page.evaluate(() =>
    [...document.querySelectorAll('button,a')].map((b) => (b.innerText || '').trim()).filter(Boolean)
  );
  console.log('=== 可点元素 ===', JSON.stringify(btns.slice(0, 30)));

  for (const name of [/stream in 2d/i, /^play$/i]) {
    const el = page.getByRole('button', { name }).first();
    if (await el.count()) {
      console.log('--- 点击', String(name));
      await el.click({ timeout: 8000 }).catch((e) => console.log('   点击失败', String(e).slice(0, 80)));
      await page.waitForTimeout(12000);
      if (playerPage) { await playerPage.waitForTimeout(12000).catch(() => {}); }
      break;
    }
  }

  const urlNow = page.url();
  const pUrl = playerPage ? playerPage.url() : '(无新窗口)';
  const frames = page.frames().map((f) => f.url());
  const shot = path.join(OUT, 'store-item-play.png');
  await page.screenshot({ path: shot });

  fs.writeFileSync(path.join(OUT, 'store-play-probe.json'), JSON.stringify({ item: ITEM, urlNow, pUrl, frames, rec }, null, 2), 'utf8');

  console.log('=== 当前页 ===', urlNow);
  console.log('=== 播放页 ===', pUrl);
  console.log('=== frames ===');
  for (const f of frames) console.log('   ' + f.slice(0, 180));
  console.log('=== 凭据/流相关请求 ===');
  for (const r of rec) {
    if (r.url && !/market\.gracia\.ai|streaming|player|viewer|gstatic|sdk/i.test(r.url)) continue;
    if (r.method) console.log(`  [${r.tag}] ${r.method} ${r.url.slice(0, 150)} ${Object.keys(r.headers || {}).length ? JSON.stringify(r.headers).slice(0, 220) : ''}`);
    else console.log(`  [${r.tag}] ${r.status || ''} ${r.ct || ''} ${r.len ? 'len=' + r.len : ''} ${(r.url || '').slice(0, 140)} ${r.body ? r.body.replace(/\s+/g, ' ').slice(0, 260) : ''} ${r.err || ''}`);
  }

  await browser.close();
})();
