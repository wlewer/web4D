const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--enable-unsafe-webgpu','--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errs = [];
  page.on('console', (m) => { if (m.type()==='error' && !/WebSocket|ERR_CONNECTION_REFUSED/.test(m.text())) errs.push(m.text().slice(0,120)); });
  await page.goto('http://127.0.0.1:5180/engine/assets-lab.html#wall', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(6000);
  const info = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('#wallGrid .wall-card')];
    const imgs = [...document.querySelectorAll('#wallGrid .wall-card img')];
    return {
      cards: cards.length,
      imgs: imgs.length,
      loaded: imgs.filter(i => i.naturalWidth > 0).length,
      first5: cards.slice(0, 6).map(c => c.querySelector('.wn')?.textContent),
    };
  });
  await page.screenshot({ path: 'verify/wall-12.png' });
  // 点开第一个真实卡片
  const first = page.locator('#wallGrid .wall-card').first();
  await first.click().catch(()=>{});
  await page.waitForTimeout(15000);
  const frame = await page.locator('#wallFrame').getAttribute('src').catch(()=>null);
  const hud = await page.evaluate(() => {
    const f = document.querySelector('#wallFrame');
    try { const d = f.contentDocument; return d ? { pts: d.getElementById('pointCount')?.textContent, sh: d.getElementById('shDeg')?.textContent } : null; } catch { return null; }
  });
  await page.screenshot({ path: 'verify/wall-open.png' });
  console.log(JSON.stringify({ info, frame, hud, errs: errs.slice(0,3) }, null, 2));
  await browser.close();
})();
