const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--enable-unsafe-webgpu','--ignore-gpu-blocklist','--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errs=[], logs=[];
  page.on('console', m=>{ const t=m.text(); logs.push(t); if(m.type()==='error' && !/WebSocket|ERR_CONNECTION_REFUSED/.test(t)) errs.push(t.slice(0,140)); });
  await page.goto('http://127.0.0.1:5180/engine/embed/host.html', { waitUntil: 'domcontentloaded', timeout: 60000 });
  let state='';
  for (let i=0;i<80;i++){ await page.waitForTimeout(500); state = await page.evaluate(()=>globalThis.__player?.getState?.()||''); if (state==='ready') break; }
  const info = await page.evaluate(() => ({ state: globalThis.__player?.getState(), points: globalThis.__player?.getPointCount(), caps: globalThis.__player?.getCapabilities(), asset: globalThis.__player?.getAsset()?.name }));
  await page.click('#seek'); await page.waitForTimeout(600);
  const seekStatus = await page.textContent('#status');
  await page.click('#snap'); await page.waitForTimeout(1500);
  const snap = await page.evaluate(() => { const i=document.getElementById('shot'); return { shown: i.style.display, w: i.naturalWidth }; });
  await page.screenshot({ path: 'verify/embed-host.png' });
  const spam = logs.filter(t=>/Set animation time to |TimeCalculator\] Time set to/.test(t)).length;
  console.log(JSON.stringify({ info, seekStatus, snap, spamLogs: spam, errs: errs.slice(0,3) }, null, 2));
  await browser.close();
})();
