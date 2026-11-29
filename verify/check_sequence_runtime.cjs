// 分段流式的运行时质量门：显存收敛 + 失败退避（不是只看能播，而是看生命周期与异常路径）。
// 用法：node verify/check_sequence_runtime.cjs
const { chromium } = require('C:/Users/boston/.workbuddy/binaries/node/workspace/node_modules/playwright');
const URL0 = 'http://127.0.0.1:5180/engine/?model=cat&embed=1&selfplay=1';

async function ready(p) {
  await p.waitForFunction(() => document.getElementById('statusLine')?.textContent?.includes('就绪'), null, { timeout: 180000 });
  await p.waitForTimeout(1200);
}

(async () => {
  const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
  const p = await b.newPage({ viewport: { width: 1000, height: 650 } });
  p.on('dialog', d => d.dismiss().catch(() => {}));
  let fails = 0;
  const assert = (ok, msg) => { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) fails++; };

  await p.goto(URL0, { waitUntil: 'domcontentloaded' });
  await ready(p);
  const live = () => p.evaluate(() => {
    const f = [...document.querySelectorAll('iframe')].find(x => (x.src || '').includes('/engine/'));
    const win = f ? f.contentWindow : window;
    const app = win.gaussianApp;
    const pc = app?.getFullModels?.()[0]?.pointCloud;
    const C = pc?.constructor;
    return {
      live: C?.getLiveCount ? C.getLiveCount() : -1,
      models: app?.getFullModels?.().length ?? -1,
      visible: app?.getModelManager?.().getVisibleModels?.().length ?? -1,
      seq: win.__web4dSeq?.(),
    };
  });

  // —— 1) 显存生命周期：连跳 6 段后 liveCount 必须收敛 ——
  await p.evaluate(() => { const pb = document.getElementById('playBtn'); if (pb.textContent.includes('暂停')) pb.click(); });
  for (const f of [0.9, 0.2, 0.8, 0.1, 0.95, 0.5]) {
    await p.evaluate((ff) => { const s = document.getElementById('timeSlider'); s.value = String(ff); s.dispatchEvent(new Event('input', { bubbles: true })); }, f);
    await p.waitForTimeout(700);
  }
  await p.waitForTimeout(4000);
  const s1 = await live();
  assert(s1.live === 1, `跳 6 段后 PointCloud.liveCount=${s1.live}（期望 1；修复前每段泄漏）`);
  assert(s1.models === 1 && s1.visible === 1, `模型数 models=${s1.models} visible=${s1.visible}（期望 1/1）`);
  assert(s1.seq?.idx === 5, `当前段 idx=${s1.seq?.idx}（期望 5）`);
  const lt = s1.seq?.lastTiming;
  assert(!!lt && lt.ms > 0 && lt.ms < 4000, `段加载耗时 ${lt ? lt.ms + 'ms' : '未记录'}（预取预算约 3s）`);

  // —— 2) 失败退避：拦截第 4 段（03.onnx），10s 内请求数必须远小于逐帧重试 ——
  let hits = 0;
  await p.route('**/sequences/cat/08.onnx', (route) => { hits++; route.abort('failed').catch(() => {}); });
  await p.evaluate(() => { const s = document.getElementById('timeSlider'); s.value = '0.82'; s.dispatchEvent(new Event('input', { bubbles: true })); });
  await p.waitForTimeout(10000);
  const st = await p.evaluate(() => document.getElementById('statusLine')?.textContent || '');
  assert(hits <= 12, `失败段请求次数=${hits}（≤12 视为已退避；逐帧重试会到数百）`);
  assert(/加载失败|第 9\/10|分段流式/.test(st), `失败期间状态栏有反馈：${st.slice(0, 60)}`);

  // —— 3) 解除拦截后自动恢复 ——
  await p.unroute('**/sequences/cat/08.onnx');
  await p.waitForFunction(() => {
    const s = document.getElementById('timeSlider'); s.value = '0.81'; s.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }, null, { timeout: 5000 });
  let recovered = false;
  for (let i = 0; i < 20; i++) {
    await p.waitForTimeout(1500);
    const cur = await live();
    if (cur.seq?.idx === 8) { recovered = true; break; }
    await p.evaluate(() => { const s = document.getElementById('timeSlider'); s.value = '0.81'; s.dispatchEvent(new Event('input', { bubbles: true })); });
  }
  assert(recovered, '解除拦截后能切到第 9 段');

  console.log(fails === 0 ? 'PASS sequence runtime' : `FAILED ${fails} checks`);
  await b.close();
  process.exit(fails === 0 ? 0 : 1);
})();
