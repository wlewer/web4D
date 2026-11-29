// 验：?seq= 分段流式 —— 拖到中点/末尾应自动换段，画面为对应段内容，无崩溃。
const { chromium } = require('C:/Users/boston/.workbuddy/binaries/node/workspace/node_modules/playwright');
const BASE = 'http://127.0.0.1:5180/engine/';
const SEQ = '/engine/models/sequences/cat.json';
const S0A = '/engine/models/sequences/cat/00.onnx';
const S0M = '/engine/models/sequences/cat/00.motion.bin';

(async () => {
  const b = await chromium.launch({ headless:false, channel:'chrome', args:['--enable-unsafe-webgpu','--ignore-gpu-blocklist'] });
  const p = await b.newPage({ viewport:{width:1280,height:720} });
  const errs = [];
  p.on('dialog', d=>d.dismiss().catch(()=>{}));
  p.on('pageerror', e=>errs.push('pageerror '+String(e).slice(0,160)));
  p.on('console', m=>{ if(m.type()==='error') errs.push(m.text().slice(0,200)); });
  const url = `${BASE}?seq=${SEQ}&asset=${S0A}&motion=${S0M}&duration=50&orbit=0&name=cat-seq&embed=1&selfplay=1`;
  await p.goto(url, { waitUntil:'domcontentloaded' });
  await p.waitForFunction(() => {
    const s = document.getElementById('statusLine');
    return s && s.textContent.includes('就绪');
  }, null, { timeout: 180000 });
  await p.waitForTimeout(1500);

  // 暂停后拖到 25s（第 6 段）
  await p.evaluate(() => {
    const pb = document.getElementById('playBtn');
    if (pb && pb.textContent.includes('暂停')) pb.click();
    const s = document.getElementById('timeSlider'); s.value = '0.5';
    s.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await p.waitForTimeout(9000);
  console.log('T50', await p.evaluate(()=>document.getElementById('statusLine')?.textContent));
  await p.screenshot({ path:'D:/HBuilderProjects/web4D/verify/seq-cat-t50.png' });

  // 拖到 45s（第 10 段）
  await p.evaluate(() => {
    const s = document.getElementById('timeSlider'); s.value = '0.9';
    s.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await p.waitForTimeout(9000);
  console.log('T90', await p.evaluate(()=>document.getElementById('statusLine')?.textContent));
  await p.screenshot({ path:'D:/HBuilderProjects/web4D/verify/seq-cat-t90.png' });

  // 连续播放跨段：回到 0.06 播放 6s，看是否进入第 2 段
  await p.evaluate(() => {
    const s = document.getElementById('timeSlider'); s.value = '0.06';
    s.dispatchEvent(new Event('input', { bubbles: true }));
    const pb = document.getElementById('playBtn');
    if (pb && !pb.textContent.includes('暂停')) pb.click();
  });
  await p.waitForTimeout(8000);
  console.log('PLAY', await p.evaluate(()=>({ t: document.getElementById('timeValue')?.textContent, s: document.getElementById('statusLine')?.textContent })));
  await p.screenshot({ path:'D:/HBuilderProjects/web4D/verify/seq-cat-play.png' });
  console.log('ERRORS', errs.slice(-8));
  await b.close();
})();
