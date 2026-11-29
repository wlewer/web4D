const { chromium } = require('playwright');
(async () => {
  // 不加 --autoplay-policy：模拟真实浏览器的自动播放拦截
  const browser = await chromium.launch({ headless: false, channel: 'chrome',
    args: ['--enable-unsafe-webgpu','--ignore-gpu-blocklist','--autoplay-policy=document-user-activation-required'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto('http://127.0.0.1:5180/engine/?model=newjazz&embed=1&selfplay=1', { waitUntil: 'domcontentloaded', timeout: 60000 });
  for (let i=0;i<80;i++){ await page.waitForTimeout(500); const s = await page.evaluate(() => document.getElementById('statusLine')?.textContent || ''); if (s.includes('就绪')) break; }
  await page.waitForTimeout(2500);
  const st = await page.evaluate(() => {
    const a = globalThis.__web4dAudio;
    const btn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('开启原声'));
    return { paused: a?.paused, ready: a?.readyState, btn: !!btn };
  });
  console.log(JSON.stringify(st));
  await page.screenshot({ path: 'verify/audio-unlock.png' });
  await browser.close();
})();
