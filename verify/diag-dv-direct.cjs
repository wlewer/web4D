// 诊断 2：content=<ply 路径列表> 直载，及点击 View 兜底。
const { chromium } = require('playwright');
const HQ = '/4dgs/demo/wedding/200w+sh2_v2/00.c.ply,/4dgs/demo/wedding/200w+sh2_v2/01.c.ply';
const cases = [
  { name: 'content-hq', url: `http://127.0.0.1:5180/dv/viewer/?showdemo=4dv&content=${encodeURIComponent(HQ)}&nowheel&lang=en&autostart=1` },
  { name: 'path-key-clickview', url: 'http://127.0.0.1:5180/dv/viewer/wedding?showdemo=4dv&nowheel&lang=en&autostart=1' },
];
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
  const out = [];
  for (const c of cases) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const reqs = [];
    page.on('request', (r) => { const u = r.url(); if (/\.c\.ply/.test(u)) reqs.push(u.replace('http://127.0.0.1:5180', '').slice(0, 110)); });
    await page.goto(c.url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForTimeout(12000);
    if (!reqs.length) {
      const v = page.locator('button', { hasText: /^View$/ }).first();
      if (await v.count()) { await v.click({ timeout: 5000 }).catch(() => {}); }
      await page.waitForTimeout(15000);
    } else {
      await page.waitForTimeout(10000);
    }
    const dom = await page.evaluate(() => ({
      text: document.body.innerText.replace(/\s+/g, ' ').slice(0, 160),
      canvases: document.querySelectorAll('canvas').length,
    }));
    const shot = `verify/diag-content-${c.name}.png`;
    await page.screenshot({ path: shot });
    out.push({ name: c.name, reqs: reqs.slice(0, 6), reqCount: reqs.length, dom, shot });
    await page.close();
  }
  console.log(JSON.stringify(out, null, 2));
  await browser.close();
})();
