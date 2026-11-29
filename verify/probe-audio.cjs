const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome',
    args: ['--enable-unsafe-webgpu','--ignore-gpu-blocklist','--autoplay-policy=no-user-gesture-required'] });
  // 1) 引擎内置资产 hq：自动播放 + 音频同步
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto('http://127.0.0.1:5180/engine/?model=hq', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(14000);
  const a1 = await page.evaluate(() => {
    const a = globalThis.__web4dAudio;
    return a ? { src: a.src.split('/').slice(-2).join('/'), paused: a.paused, t: +a.currentTime.toFixed(2), dur: +a.duration.toFixed(2), ready: a.readyState, err: a.error && a.error.code } : null;
  });
  // seek 到 0.8
  await page.evaluate(() => {
    const s = document.getElementById('timeSlider');
    s.value = '0.8';
    s.dispatchEvent(new Event('input', { bubbles: true }));
    s.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.waitForTimeout(1200);
  const a2 = await page.evaluate(() => {
    const a = globalThis.__web4dAudio;
    const tv = document.getElementById('timeValue')?.textContent;
    return a ? { tv, t: +a.currentTime.toFixed(2), dur: +a.duration.toFixed(2), paused: a.paused } : null;
  });
  await page.close();

  // 2) 作品墙：jazz 卡片（带原声）
  const wall = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await wall.goto('http://127.0.0.1:5180/engine/assets-lab.html#wall', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await wall.waitForTimeout(5000);
  const card = wall.locator('#wallGrid .wall-card', { hasText: 'jazz' }).first();
  await card.click().catch(()=>{});
  await wall.waitForTimeout(12000);
  const wallInfo = await wall.evaluate(() => {
    const f = document.querySelector('#wallFrame');
    const src = f?.getAttribute('src') || '';
    let a = null;
    try { const aa = f.contentWindow?.__web4dAudio; if (aa) a = { paused: aa.paused, t: +aa.currentTime.toFixed(2), dur: +aa.duration.toFixed(2), src: aa.src.split('/').slice(-2).join('/') }; } catch {}
    return { src: src.slice(0, 160), audio: a };
  });
  const chips = await wall.evaluate(() => [...document.querySelectorAll('#wallGrid .wall-card .chip')].slice(0, 4).map(c => c.textContent));
  await wall.screenshot({ path: 'verify/wall-audio-chips.png' });
  console.log(JSON.stringify({ engine: { a1, a2 }, wall: wallInfo, chips }, null, 2));
  await browser.close();
})();
