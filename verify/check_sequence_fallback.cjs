// 清单不可用时的回退质量门：必须回退「本段窗口」循环，绝不能拿全片时长硬播单段。
// 覆盖：404、版本不兼容 两种失败路径。
const { chromium } = require('C:/Users/boston/.workbuddy/binaries/node/workspace/node_modules/playwright');
const BASE = 'http://127.0.0.1:5180/engine/';
const URL0 = `${BASE}?asset=/engine/models/sequences/cat/00.onnx&motion=/engine/models/sequences/cat/00.motion.bin&duration=50&window=5&seq=/engine/models/sequences/cat.json&orbit=0&name=cat&embed=1&selfplay=1`;

async function ready(p) {
  await p.waitForFunction(() => {
    const s = document.getElementById('statusLine')?.textContent || '';
    return s.includes('回退') || s.includes('就绪');
  }, null, { timeout: 180000 });
  await p.waitForTimeout(1200);
}

(async () => {
  const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
  let fails = 0;
  const assert = (ok, msg) => { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) fails++; };

  // —— 1) 清单 404 ——
  {
    const p = await b.newPage({ viewport: { width: 900, height: 600 } });
    p.on('dialog', d => d.dismiss().catch(() => {}));
    await p.route('**/sequences/cat.json', r => r.abort('failed').catch(() => {}));
    await p.goto(URL0, { waitUntil: 'domcontentloaded' });
    await ready(p);
    const s = await p.evaluate(() => ({
      st: document.getElementById('statusLine')?.textContent || '',
      seq: window.__web4dSeq?.(),
      t: Number(document.getElementById('timeValue')?.textContent),
    }));
    assert(/回退/.test(s.st), `404 时状态栏明确回退：${s.st.slice(0, 60)}`);
    assert(!s.seq, '404 时未启用分段控制器');
    // 等真正开始播放（t 在推进），再量 1.2s 的 t 增量：
    // 5s 周期 ≈0.24；若错误地按 50s 播 ≈0.024
    const readT = () => p.evaluate(() => Number(document.getElementById('timeValue')?.textContent));
    let a = await readT();
    for (let i = 0; i < 20; i++) { await p.waitForTimeout(600); const b2 = await readT(); if (b2 !== a) { a = b2; break; } }
    await p.waitForTimeout(1200);
    const b3 = await readT();
    const d = (b3 - a + 1) % 1;
    assert(d > 0.15, `回退周期应为 5s（1.2s 内 Δt=${d.toFixed(3)}；50s 周期≈0.024）`);
    await p.close();
  }

  // —— 2) 清单版本不兼容 ——
  {
    const p = await b.newPage({ viewport: { width: 900, height: 600 } });
    p.on('dialog', d => d.dismiss().catch(() => {}));
    await p.route('**/sequences/cat.json', async (r) => {
      const res = await r.fetch();
      const j = await res.json();
      j.v = 999;
      await r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(j) });
    });
    await p.goto(URL0, { waitUntil: 'domcontentloaded' });
    await ready(p);
    const s = await p.evaluate(() => ({ st: document.getElementById('statusLine')?.textContent || '', seq: window.__web4dSeq?.() }));
    assert(/回退/.test(s.st) && /版本/.test(s.st), `v=999 被拒并回退：${s.st.slice(0, 80)}`);
    assert(!s.seq, '版本不符时未启用分段控制器');
    await p.close();
  }

  // —— 3) 老链接不带 window：必须从 sidecar 的 duration 回退 ——
  {
    const p = await b.newPage({ viewport: { width: 900, height: 600 } });
    p.on('dialog', d => d.dismiss().catch(() => {}));
    const legacy = URL0.replace('&window=5', '');
    await p.route('**/sequences/cat.json', r => r.abort('failed').catch(() => {}));
    await p.goto(legacy, { waitUntil: 'domcontentloaded' });
    await ready(p);
    const st = await p.evaluate(() => document.getElementById('statusLine')?.textContent || '');
    const readT = () => p.evaluate(() => Number(document.getElementById('timeValue')?.textContent));
    let a = await readT();
    for (let i = 0; i < 20; i++) { await p.waitForTimeout(600); const b2 = await readT(); if (b2 !== a) { a = b2; break; } }
    await p.waitForTimeout(1200);
    const d2 = ((await readT()) - a + 1) % 1;
    assert(/回退/.test(st) && d2 > 0.15, `无 window 参数时从 sidecar 回退：${st.slice(0, 50)}；Δt=${d2.toFixed(3)}`);
    await p.close();
  }

  console.log(fails === 0 ? 'PASS sequence fallback' : `FAILED ${fails} checks`);
  await b.close();
  process.exit(fails === 0 ? 0 : 1);
})();
