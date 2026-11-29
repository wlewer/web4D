/**
 * Gracia store 播放页取证（只读）
 *
 * 目标只有一个：搞清「store 里的作品，官方播放器是用什么凭据、什么接口把流拉起来的」。
 * 只记录请求/响应头与前 1KB 响应体，不下载任何资产分片。
 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const OUT = path.resolve(__dirname, 'out/gracia-store');
const LIST = process.argv[2] || 'https://gracia.ai/store/projects?page=2';
const ITEM = process.argv[3] || ''; // 可选：直接给作品页 URL

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  });
  const page = await ctx.newPage();

  const rec = [];
  ctx.on('request', (req) => {
    const u = req.url();
    if (!/gracia\.ai/.test(u)) return;
    const h = req.headers();
    const keep = {};
    for (const k of Object.keys(h)) {
      if (/token|key|auth|cookie|origin|referer/i.test(k)) keep[k] = k === 'cookie' ? '<cookie>' : h[k];
    }
    rec.push({ phase: 'req', method: req.method(), url: u, headers: keep });
  });
  ctx.on('response', async (res) => {
    const u = res.url();
    if (!/gracia\.ai/.test(u)) return;
    const ct = (res.headers()['content-type'] || '').split(';')[0];
    const r = { phase: 'res', status: res.status(), ct, url: u };
    if (/streaming|content\//.test(u) && /json/.test(ct)) {
      try { r.body = (await res.body()).toString('utf8').slice(0, 1200); } catch {}
    }
    rec.push(r);
  });

  await page.goto(LIST, { waitUntil: 'networkidle', timeout: 90000 });
  await page.waitForTimeout(4000);

  // 收集 store 作品链接
  const links = await page.evaluate(() =>
    [...document.querySelectorAll('a[href]')]
      .map((a) => a.getAttribute('href'))
      .filter((h) => h && /store/i.test(h))
  );
  const uniq = [...new Set(links)];
  console.log('=== store 链接样本 ===');
  for (const l of uniq.slice(0, 15)) console.log('  ' + l);

  // 点第一张卡片进去（优先带 streamable 的）
  let target = ITEM;
  if (!target) {
    const card = page.locator('a[href*="/store/"]').first();
    if (await card.count()) {
      const href = await card.getAttribute('href');
      target = href.startsWith('http') ? href : 'https://gracia.ai' + href;
      await card.click({ timeout: 15000 }).catch(() => {});
      await page.waitForTimeout(12000);
    }
  } else {
    await page.goto(target, { waitUntil: 'networkidle', timeout: 90000 });
    await page.waitForTimeout(12000);
  }

  const finalUrl = page.url();
  const text = await page.evaluate(() => (document.body.innerText || '').slice(0, 2500));
  await page.screenshot({ path: path.join(OUT, 'store-item.png') });

  fs.writeFileSync(path.join(OUT, 'store-item-probe.json'),
    JSON.stringify({ list: LIST, clicked: target, finalUrl, rec, text }, null, 2), 'utf8');

  console.log('=== 最终 URL ===', finalUrl);
  console.log('=== 关键请求（streaming / content / token） ===');
  for (const r of rec) {
    if (r.phase !== 'req') continue;
    if (!/streaming|viewer|token|session|play|content\//i.test(r.url)) continue;
    console.log(`  ${r.method} ${r.url.slice(0, 160)}`);
    const hk = Object.keys(r.headers);
    if (hk.length) console.log(`      headers: ${JSON.stringify(r.headers).slice(0, 300)}`);
  }
  console.log('=== 相关响应 ===');
  for (const r of rec) {
    if (r.phase !== 'res') continue;
    if (!/streaming|content\/|token|session/i.test(r.url)) continue;
    console.log(`  ${r.status} ${r.ct} ${r.url.slice(0, 140)}`);
    if (r.body) console.log('      ' + r.body.replace(/\s+/g, ' ').slice(0, 400));
  }
  console.log('=== 页面文字 ===');
  console.log(text.slice(0, 1200));

  await browser.close();
})();
