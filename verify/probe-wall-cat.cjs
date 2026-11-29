// 验：作品墙 → 点开 cat → 本段 5s 播放在 10/50/90% 三处都完整（头部不消失）。
const { chromium } = require('C:/Users/boston/.workbuddy/binaries/node/workspace/node_modules/playwright');
(async () => {
  const b = await chromium.launch({ headless:false, channel:'chrome', args:['--enable-unsafe-webgpu','--ignore-gpu-blocklist'] });
  const p = await b.newPage({ viewport:{width:1600,height:900} });
  p.on('dialog', d=>d.dismiss().catch(()=>{}));
  await p.goto('http://127.0.0.1:5180/wall', { waitUntil:'domcontentloaded' });
  await p.waitForTimeout(2500);
  const cards = await p.evaluate(() => [...document.querySelectorAll('button[title]')].map(b => b.textContent || '').slice(0, 20));
  console.log('CARDS', JSON.stringify(cards.slice(0,12)));
  // 点 cat 卡片
  await p.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find(b => (b.textContent || '').includes('cat') && (b.textContent || '').toLowerCase().includes('4dgs'));
    btn?.click();
  });
  await p.waitForTimeout(1500);
  const iframe = p.frames().find(f => f.url().includes('/engine/'));
  console.log('IFRAME', iframe?.url()?.slice(0, 200));
  // 等 iframe 内就绪
  const fr = p.frameLocator('iframe');
  try {
    await p.waitForFunction(() => {
      const f = [...document.querySelectorAll('iframe')].find(x => (x.src||'').includes('/engine/'));
      const d = f?.contentDocument;
      const s = d?.getElementById('statusLine');
      return !!(s && s.textContent.includes('就绪'));
    }, null, { timeout: 180000 });
  } catch (e) { console.log('wait ready fail', String(e).slice(0,120)); }
  await p.waitForTimeout(1500);
  console.log('META', await p.evaluate(() => document.querySelector('aside')?.parentElement?.querySelector('.pointer-events-none')?.textContent?.slice(0,160)));
  for (const f of [0.1, 0.5, 0.9]) {
    await p.evaluate((ff) => {
      const f = [...document.querySelectorAll('iframe')].find(x => (x.src||'').includes('/engine/'));
      const d = f?.contentDocument; if (!d) return;
      const pb = d.getElementById('playBtn'); if (pb && pb.textContent.includes('暂停')) pb.click();
      const s = d.getElementById('timeSlider'); s.value = String(ff); s.dispatchEvent(new Event('input', {bubbles:true}));
    }, f);
    await p.waitForTimeout(1200);
    await p.screenshot({ path: `D:/HBuilderProjects/web4D/verify/wall-cat-t${Math.round(f*100)}.png` });
  }
  console.log('DONE');
  await b.close();
})();
