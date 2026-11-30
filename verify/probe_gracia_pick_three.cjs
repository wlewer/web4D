/**
 * 从 store/projects?page=2 列表页「逐个点击进入」三个指定作品详情页取证。
 * 用户要求：必须从列表点进去，一个个拿到链接后再下载分析。
 *
 * 记录：卡片是否在列表、点击后 URL、详情标题、可点按钮（Stream in 2D/Play）、
 *       详情 API 的体积/动态性/2D 可看、海报、时长、截图。
 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const OUT = path.resolve(__dirname, 'out/gracia-store/pick-three');
const LIST = 'https://gracia.ai/store/projects?page=2';
const TARGETS = [
  { id: '62972fdd-96a8-466f-b84f-4cd829ad9792', name: 'Raw Meets Raw' },
  { id: 'fb2c0e4a-a38a-4310-be0d-d990f2b32575', name: 'Wheel of Wonder' },
  { id: '9a823a69-d1c5-420a-84d2-be644e3920b0', name: 'Il Pizzaiolo' },
];

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  });
  const api = [];
  ctx.on('response', async (res) => {
    const u = res.url();
    if (/market\.gracia\.ai\/api\/v1\/content\/[0-9a-f-]+$/.test(u) && /json/.test(res.headers()['content-type'] || '')) {
      try {
        const j = JSON.parse((await res.body()).toString('utf8'));
        api.push({ url: u, title: j.title, totalBytes: j.totalFileSizeInBytes,
          is2D: j.is2DViewerEnabled, isDynamic: j.isDynamic,
          partType: (j.contentParts || [])[0]?.type, previews: (j.previews || []).length });
      } catch {}
    }
  });

  const page = await ctx.newPage();
  await page.goto(LIST, { waitUntil: 'networkidle', timeout: 90000 });
  await page.waitForTimeout(4000);
  await page.getByRole('button', { name: /that's ok/i }).click({ timeout: 3000 }).catch(() => {});

  // 列表页上三个目标 id 是否出现
  const listHrefs = await page.evaluate(() =>
    [...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')).filter(Boolean));
  const report = [];
  for (const t of TARGETS) {
    const row = { ...t, inList: listHrefs.some((h) => h.includes(t.id)), clickPath: '' };
    const card = page.locator(`a[href*="${t.id}"]`).first();
    if (await card.count()) {
      try {
        const href = await card.getAttribute('href');
        row.clickPath = href;
        await card.click({ timeout: 12000 });
        await page.waitForTimeout(6000);
      } catch (e) { row.clickErr = String(e).slice(0, 100); }
    } else {
      // 列表页可能只渲染部分卡片：滚动后再找一次
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await page.waitForTimeout(1500);
      const card2 = page.locator(`a[href*="${t.id}"]`).first();
      if (await card2.count()) {
        row.clickPath = await card2.getAttribute('href');
        await card2.click({ timeout: 12000 }).catch((e) => { row.clickErr = String(e).slice(0, 100); });
        await page.waitForTimeout(6000);
      } else {
        row.fallback = '列表页未渲染该卡片，详情页直达核实';
        const url = `/store/creator/content/${t.id}`;
        await page.goto('https://gracia.ai' + url, { waitUntil: 'networkidle', timeout: 90000 });
        await page.waitForTimeout(5000);
      }
    }
    row.finalUrl = page.url();
    row.buttons = await page.evaluate(() =>
      [...document.querySelectorAll('button,a')].map((b) => (b.innerText || '').trim()).filter(Boolean).slice(0, 25));
    row.text = (await page.evaluate(() => document.body.innerText || '')).slice(0, 900);
    await page.screenshot({ path: path.join(OUT, `${t.id.slice(0, 8)}.png`) }).catch(() => {});
    // 回到列表页进入下一个
    await page.goto(LIST, { waitUntil: 'networkidle', timeout: 90000 });
    await page.waitForTimeout(2500);
    report.push(row);
  }

  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify({ list: LIST, report, api }, null, 2), 'utf8');
  console.log('=== 逐个点击进入结果 ===');
  for (const r of report) {
    console.log(`\n[${r.name}] ${r.id}`);
    console.log(`  列表页出现=${r.inList}  点击路径=${r.clickPath || '(无)'} ${r.fallback || ''}`);
    console.log(`  最终URL=${r.finalUrl}`);
    console.log(`  按钮=${JSON.stringify(r.buttons.slice(0, 12))}`);
    console.log(`  文字=${r.text.replace(/\s+/g, ' ').slice(0, 260)}`);
  }
  console.log('\n=== 详情 API ===');
  for (const a of api) console.log('  ' + JSON.stringify(a));
  await browser.close();
})();
