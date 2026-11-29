/**
 * 作品墙切换 iframe 时不应闪现引擎调试面板。
 * 判据：embed=1 页面从首帧起 body 就带 embed class，side-panel 恒 display:none。
 * 用 addInitScript 在 DOM 创建早期轮询采样，捕捉「先显示后隐藏」的时序窗口。
 */
const { chromium } = require('C:/Users/boston/.workbuddy/binaries/node/workspace/node_modules/playwright');
const fs = require('fs');
const OUT = 'D:/HBuilderProjects/web4D/verify/out/embed-no-flash';
fs.mkdirSync(OUT, { recursive: true });

(async () => {
  const browser = await chromium.launch({
    headless: false, channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
  });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  // 在文档脚本执行前就开始采样
  await ctx.addInitScript(() => {
    window.__flashSamples = [];
    const tick = () => {
      const b = document.body;
      if (!b) return;
      const sp = document.getElementById('sidePanel');
      window.__flashSamples.push({
        t: Math.round(performance.now()),
        embedClass: b.classList.contains('embed'),
        panelDisplay: sp ? getComputedStyle(sp).display : 'not-yet',
      });
    };
    tick();
    const id = setInterval(tick, 8);
    setTimeout(() => clearInterval(id), 3000);
  });

  const page = await ctx.newPage();
  const url = 'http://127.0.0.1:5180/engine/?embed=1&selfplay=1&model=proc';
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForTimeout(3500);

  const samples = await page.evaluate(() => window.__flashSamples || []);
  // 只看 sidePanel 已存在的采样；任何一帧 display != none 即为闪现
  const withPanel = samples.filter(s => s.panelDisplay !== 'not-yet');
  const flashing = withPanel.filter(s => s.panelDisplay !== 'none');
  const firstWithPanel = withPanel[0] || null;

  const report = {
    url,
    totalSamples: samples.length,
    panelSamples: withPanel.length,
    firstWithPanel,
    flashFrames: flashing.length,
    flashDetail: flashing.slice(0, 5),
    verdict: flashing.length === 0 ? 'NO_FLASH' : 'FLASH_DETECTED',
  };
  fs.writeFileSync(`${OUT}/report.json`, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  await browser.close();
  process.exit(report.verdict === 'NO_FLASH' ? 0 : 1);
})().catch(e => { console.error('FATAL', e); process.exit(2); });
