const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--enable-unsafe-webgpu','--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const logs=[]; page.on('console', m=>logs.push(m.type()+':'+m.text().slice(0,160)));
  await page.goto('http://127.0.0.1:5180/engine/embed/host.html', { waitUntil: 'domcontentloaded', timeout: 60000 });
  for (let i=0;i<80;i++){ await page.waitForTimeout(500); const s = await page.evaluate(()=>globalThis.__player?.getState?.()); if (s==='ready') break; }
  const direct = await page.evaluate(async () => {
    try { const s = await globalThis.__player.snapshot(0.5); return { ok:true, w:s.width, h:s.height, len:s.dataUrl.length }; }
    catch (e) { return { ok:false, err:String(e) }; }
  });
  const status = await page.textContent('#status').catch(()=>null);
  console.log(JSON.stringify({ direct, status, logs: logs.filter(l=>/snapshot|error|Error/.test(l)).slice(-6) }, null, 2));
  await browser.close();
})();
