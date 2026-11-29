const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome',
    args: ['--enable-unsafe-webgpu','--ignore-gpu-blocklist','--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto('http://127.0.0.1:5180/engine/?model=hq', { waitUntil: 'domcontentloaded', timeout: 60000 });
  // 等状态行出现“就绪”
  for (let i=0;i<80;i++){ await page.waitForTimeout(500); const s = await page.evaluate(() => document.getElementById('statusLine')?.textContent || ''); if (s.includes('就绪')) break; }
  await page.waitForTimeout(2500);
  const playing = await page.evaluate(() => { const a=globalThis.__web4dAudio; return { paused:a?.paused, t:a?+a.currentTime.toFixed(2):null, dur:a?+a.duration.toFixed(2):null }; });
  // 暂停 + seek 0.5
  await page.evaluate(() => document.getElementById('playBtn').click());
  await page.evaluate(() => { const s=document.getElementById('timeSlider'); s.value='0.5'; s.dispatchEvent(new Event('input',{bubbles:true})); });
  await page.waitForTimeout(600);
  const seeked = await page.evaluate(() => { const a=globalThis.__web4dAudio; return { tv:document.getElementById('timeValue')?.textContent, paused:a?.paused, t:a?+a.currentTime.toFixed(2):null, dur:a?+a.duration.toFixed(2):null }; });
  // 恢复播放 1.5s
  await page.evaluate(() => document.getElementById('playBtn').click());
  await page.waitForTimeout(1500);
  const resumed = await page.evaluate(() => { const a=globalThis.__web4dAudio; return { tv:document.getElementById('timeValue')?.textContent, paused:a?.paused, t:a?+a.currentTime.toFixed(2):null }; });
  console.log(JSON.stringify({ playing, seeked, resumed }, null, 2));
  await browser.close();
})();
