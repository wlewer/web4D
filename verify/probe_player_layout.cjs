/**
 * 运行时验收：/player 布局分组后，控件按模式正确显隐、功能不断链。
 * 用真实 Chromium 逐模式截图 + 统计可见控件；
 * 判据含阴性对照语义：若播放组在 vendor embed 仍常驻 → FAIL（旧布局回退）。
 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const OUT = path.resolve(__dirname, 'out/player-layout');
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e).slice(0, 200)));
  await page.goto('http://127.0.0.1:5180/player', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(3500);

  const snap = () => page.evaluate(() => {
    const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const tabs = [...document.querySelectorAll('button')]
      .filter((b) => /程序生成|真实视频|加载生成|自研 4DGS|4DV 火箭|4DV 婚礼|Gracia 时装/.test(b.innerText || ''))
      .map((b) => (b.innerText || '').trim());
    const labels = [...document.querySelectorAll('span')]
      .filter(visible).map((s) => s.textContent.trim()).filter((t) => /^(素材源|引擎|播放)$/.test(t));
    const sels = [...document.querySelectorAll('select')].filter(visible).map((s) => s.getAttribute('aria-label'));
    const btns = [...document.querySelectorAll('button')].filter(visible).map((b) => (b.innerText || '').trim()).filter(Boolean);
    const ifr = [...document.querySelectorAll('iframe')].map((f) => f.getAttribute('src') || '');
    const loadAsset = [...document.querySelectorAll('button')].find((b) => /加载生成素材/.test(b.innerText || ''));
    return { tabs, labels, sels, btns, ifr, loadAssetDisabled: loadAsset?.disabled ?? null };
  });

  const out = {};
  const go = async (name, tab) => {
    if (tab) {
      await page.locator('button').filter({ hasText: tab }).first().click({ timeout: 8000 });
      await sleep(2200);
    }
    out[name] = await snap();
    await page.screenshot({ path: path.join(OUT, `${name}.png`) });
  };
  await go('default', null);
  await go('gs', '自研 4DGS');
  await go('rocket', '4DV 火箭');
  await go('proc', '程序生成 4D');

  const v = {
    '7 个页签齐全': out.default.tabs.length === 7,
    '页签短名生效': out.default.tabs.includes('自研 4DGS') && out.default.tabs.includes('Gracia 时装')
      && !out.default.tabs.some((t) => t.includes('私有编码')),
    'gs 三组齐全': ['素材源', '引擎', '播放'].every((x) => out.gs.labels.includes(x)),
    'rocket 播放组隐藏（降噪判据）': !out.rocket.labels.includes('播放') && !out.rocket.labels.includes('引擎'),
    'rocket 原厂 iframe 正确': out.rocket.ifr.some((u) => u.includes('/viewer/rocket')),
    'proc 播放组恢复': out.proc.labels.includes('播放'),
    '素材源组常驻（功能链不断）': ['default', 'gs', 'rocket', 'proc'].every((k) => out[k].labels.includes('素材源')),
    '加载生成素材页签存在': out.default.tabs.includes('加载生成素材'),
    '无 JS 错误': errs.length === 0,
  };
  console.log(JSON.stringify({ verdict: v, errors: errs, snapshots: out }, null, 2));
  const bad = Object.entries(v).filter(([, ok]) => !ok).map(([k]) => k);
  console.log(`\nplayer layout runtime: ${Object.keys(v).length - bad.length}/${Object.keys(v).length} ${bad.length ? 'FAILED: ' + bad.join(',') : 'ALL PASS'}`);
  await browser.close();
  process.exit(bad.length ? 1 : 0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
