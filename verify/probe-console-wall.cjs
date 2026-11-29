const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--enable-unsafe-webgpu','--ignore-gpu-blocklist','--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errs=[]; page.on('console', m=>{ if(m.type()==='error' && !/WebSocket|ERR_CONNECTION_REFUSED/.test(m.text())) errs.push(m.text().slice(0,140)); });
  await page.goto('http://127.0.0.1:5180/wall', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(5000);
  const info = await page.evaluate(() => {
    const wallLink = [...document.querySelectorAll('nav a')].find(a => a.textContent.includes('作品墙'));
    const cards = [...document.querySelectorAll('main section button')];
    const imgs = [...document.querySelectorAll('main img')];
    return {
      path: location.pathname,
      wallHref: wallLink?.getAttribute('href') || null,
      wallExternalIcon: !!wallLink?.querySelector('svg.lucide-external-link'),
      cards: cards.length,
      imgs: imgs.length,
      loaded: imgs.filter(i => i.naturalWidth > 0).length,
      h1: document.querySelector('h1')?.textContent,
      groups: [...document.querySelectorAll('main section h2')].map(h => h.textContent),
    };
  });
  await page.screenshot({ path: 'verify/console-wall-grid.png' });
  await page.locator('main section button').first().click().catch(()=>{});
  await page.waitForTimeout(10000);
  const modal = await page.evaluate(() => {
    const f = document.querySelector('iframe[title$="渲染"]');
    return { open: !!f, src: f?.getAttribute('src')?.slice(0,160),
             back: !!([...document.querySelectorAll('button')].find(b=>b.textContent.includes('返回作品墙'))) };
  });
  await page.screenshot({ path: 'verify/console-wall-open.png' });
  await page.keyboard.press('Escape').catch(()=>{});
  await page.waitForTimeout(800);
  const closed = await page.evaluate(() => !document.querySelector('iframe[title$="渲染"]'));
  console.log(JSON.stringify({ info, modal, closed, errs: errs.slice(0,4) }, null, 2));
  await browser.close();
})();
