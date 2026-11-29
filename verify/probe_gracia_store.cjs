/**
 * Gracia store 页面取证探针（只读，不下载资产、不绕过登录）
 *
 * 目的：拿到 store/projects 页面真实数据链路的三个事实
 *   1. 页面渲染出多少个项目卡片、标题是什么
 *   2. 是哪个 API 端点返回了这份列表（含状态码 / 是否需要鉴权）
 *   3. 卡片上是否带「格式/类型」字段（能判断 4DGS vs 视频）
 *
 * 只做「打开页面 + 看网络 + 存证据」，不做任何抓取器。
 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const OUT = path.resolve(__dirname, 'out/gracia-store');
const URL = process.argv[2] || 'https://gracia.ai/store/projects?page=2';

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-blink-features=AutomationControlled'],
  });
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 1600 },
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  });
  const page = await ctx.newPage();

  const net = [];
  page.on('response', async (res) => {
    const u = res.url();
    const ct = (res.headers()['content-type'] || '').split(';')[0];
    if (!/gracia\.ai/.test(u)) return;
    if (ct === 'image' || /\.(png|jpg|jpeg|webp|woff2|css)(\?|$)/.test(u)) return;
    const rec = { status: res.status(), ct, url: u, size: null, body: null };
    try {
      const buf = await res.body();
      rec.size = buf.length;
      if (/json/.test(ct) && buf.length < 400000) rec.body = buf.toString('utf8').slice(0, 20000);
    } catch { /* 拿不到 body 不影响取证 */ }
    net.push(rec);
  });

  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));

  let navOk = true;
  try {
    await page.goto(URL, { waitUntil: 'networkidle', timeout: 90000 });
  } catch (e) {
    navOk = false;
    errors.push('goto: ' + String(e).slice(0, 200));
  }
  await page.waitForTimeout(6000);

  // 滚动触发懒加载
  for (let i = 0; i < 4; i++) {
    await page.mouse.wheel(0, 1400);
    await page.waitForTimeout(1200);
  }
  await page.waitForTimeout(2500);

  const dom = await page.evaluate(() => {
    const txt = (el) => (el ? (el.innerText || '').trim() : '');
    const links = [...document.querySelectorAll('a[href]')]
      .map((a) => ({ href: a.getAttribute('href'), text: txt(a).slice(0, 120) }))
      .filter((x) => /store|project|content/i.test(x.href || ''));
    const imgs = [...document.querySelectorAll('img')].map((i) => ({
      src: i.currentSrc || i.src,
      alt: i.alt || '',
    }));
    return {
      title: document.title,
      url: location.href,
      bodyText: (document.body.innerText || '').slice(0, 6000),
      links: links.slice(0, 120),
      imgCount: imgs.length,
      imgs: imgs.slice(0, 60),
    };
  });

  await page.screenshot({ path: path.join(OUT, 'store-page2.png'), fullPage: false });

  fs.writeFileSync(path.join(OUT, 'store-probe.json'),
    JSON.stringify({ url: URL, navOk, errors, net, dom }, null, 2), 'utf8');

  // 控制台摘要
  console.log('=== nav ===', navOk, '| pageerror', errors.length);
  console.log('=== title ===', dom.title, '| final url', dom.url);
  const api = net.filter((r) => /json/.test(r.ct || ''));
  console.log('=== JSON 接口 ===');
  for (const r of api) console.log(`  ${r.status} ${r.size}B ${r.url}`);
  const other = net.filter((r) => !/json/.test(r.ct || ''));
  console.log('=== 其它非图片响应 ===', other.length);
  for (const r of other.slice(0, 25)) console.log(`  ${r.status} ${r.ct} ${r.size}B ${r.url}`);
  console.log('=== 页面文字（前 1500） ===');
  console.log(dom.bodyText.slice(0, 1500));
  console.log('=== 相关链接 ===', dom.links.length);
  for (const l of dom.links.slice(0, 40)) console.log(`  ${l.href}  |  ${l.text.replace(/\n/g, ' / ')}`);

  await browser.close();
})();
