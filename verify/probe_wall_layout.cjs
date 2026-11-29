/** 作品墙布局取证：验证详情弹层里作品列表在画布上方、画布全宽、无右侧独占栏、按钮中文。 */
const { chromium } = require('C:/Users/boston/.workbuddy/binaries/node/workspace/node_modules/playwright');
const fs = require('fs');
const OUT = 'D:/HBuilderProjects/web4D/verify/out/wall-layout';
fs.mkdirSync(OUT, { recursive: true });

(async () => {
  const browser = await chromium.launch({
    headless: false, channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto('http://127.0.0.1:5180/wall', { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForTimeout(5000);
  await page.getByRole('button', { name: /^Singer/ }).first().click();
  await page.waitForTimeout(7000);

  const geo = await page.evaluate(() => {
    const iframe = document.querySelector('iframe');
    const rail = document.querySelector('[data-id]')?.parentElement;
    const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect();
      return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) }; };
    return { viewport: { w: innerWidth, h: innerHeight }, iframe: r(iframe), rail: r(rail),
             railText: rail?.innerText?.slice(0, 80) || '' };
  });
  await page.screenshot({ path: `${OUT}/wall-top-rail.png` });

  // iframe 内检查中文按钮 + 滑动条颜色
  let inner = null;
  for (const f of page.frames()) {
    if (!f.url().includes('/gracia/')) continue;
    inner = await f.evaluate(() => {
      const txt = document.body.innerText;
      const fill = document.querySelector('.vb-fill');
      return {
        hasChinese: ['场景', '环境光', '打开文件', '场景源', '天空', '重置视角'].filter(k => txt.includes(k)),
        englishLeft: ['Scene', 'Environment', 'Open file', 'Reset'].filter(k => txt.includes(k)),
        fillColor: fill ? getComputedStyle(fill).backgroundColor : null,
      };
    }).catch(e => ({ error: String(e).slice(0, 160) }));
    break;
  }

  const report = {
    geometry: geo,
    // 浮动面板：与画布重叠（不占布局），位于右侧空档（避开左上工具栏）
    railFloating: !!geo.rail && !!geo.iframe && geo.rail.y >= geo.iframe.y &&
                  geo.rail.x + geo.rail.w > geo.viewport.w - 20,
    canvasStartsAtTop: !!geo.iframe && geo.iframe.y < 60,
    canvasFullWidth: !!geo.iframe && geo.iframe.w >= geo.viewport.w - 4,
    canvasFullHeight: !!geo.iframe && geo.iframe.h >= geo.viewport.h - 60,
    inner,
  };
  fs.writeFileSync(`${OUT}/report.json`, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  await browser.close();
})().catch(e => { console.error('FATAL', e); process.exit(1); });
