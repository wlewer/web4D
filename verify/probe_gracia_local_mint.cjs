/**
 * 验证本地整包 .mint（商店下载资产）能否被本地 Gracia 播放器打开。
 * 用 KO（256MB）作样本：fetch → Blob → File → SDK openSource({file})。
 */
const { chromium } = require('C:/Users/boston/.workbuddy/binaries/node/workspace/node_modules/playwright');
const fs = require('fs');
const HOST = 'http://127.0.0.1:5180';
const OUT = 'D:/HBuilderProjects/web4D/verify/out/runtime/gracia-mint';
fs.mkdirSync(OUT, { recursive: true });

(async () => {
  const browser = await chromium.launch({
    headless: false, channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist',
           '--autoplay-policy=no-user-gesture-required'],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const logs = [], reqs = [];
  page.on('console', m => logs.push(m.type() + ': ' + m.text().slice(0, 300)));
  page.on('pageerror', e => logs.push('pageerror: ' + String(e).slice(0, 300)));
  page.on('request', r => reqs.push(r.url()));

  await page.goto(HOST + '/gracia/', { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForTimeout(6000);

  // 通过隐藏的 file input 注入本地 mint（构造 File 对象）
  const result = await page.evaluate(async () => {
    try {
      const r = await fetch('/gracia/mint/ko.mint');
      if (!r.ok) return { error: 'fetch ' + r.status };
      const blob = await r.blob();
      const file = new File([blob], 'ko.mint', { type: 'application/octet-stream' });
      // 用官方 initialSpawn 机位：openSource 会读 src.initialTransform，
      // 但 fileInput.onchange 只传 {file}，机位不会自动应用 —— 这里直接调 openSource。
      const tf = {
        scale: { x: 2.7848034, y: 2.784804, z: 2.7848043 },
        translation: { x: 0.0007213056, y: 1.2830416, z: -2.0126731 },
        rotation: { x: 0.9602691, y: 0.0844739, z: -0.16481338, w: 0.20876768 },
      };
      if (typeof window.__openSourceWithFile === 'function') {
        window.__openSourceWithFile(file, tf);
        return { size: blob.size, via: 'openSource', transform: true };
      }
      const input = document.getElementById('fileInput');
      if (!input) return { error: 'no fileInput / no __openSourceWithFile' };
      const dt = new DataTransfer();
      dt.items.add(file);
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return { size: blob.size, dispatched: true, transform: false };
    } catch (e) { return { error: String(e).slice(0, 300) }; }
  });
  await page.waitForTimeout(12000);
  await page.mouse.click(640, 420);
  await page.waitForTimeout(5000);

  const state = await page.evaluate(() => ({
    debug: typeof window.__graciaDebug === 'function' ? window.__graciaDebug() : null,
    title: document.querySelector('#srcToggle')?.textContent || '',
    body: (document.body.innerText || '').slice(0, 300),
  }));
  await page.screenshot({ path: `${OUT}/ko-local.png` });

  const report = {
    result, state,
    mintReqs: reqs.filter(u => u.includes('ko.mint')).slice(0, 5),
    errors: logs.filter(l => /error|fail|abort/i.test(l)).slice(-12),
  };
  fs.writeFileSync(`${OUT}/report.json`, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  await browser.close();
})().catch(e => { console.error('FATAL', e); process.exit(1); });
