const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto('http://127.0.0.1:5180/engine/assets-lab.html#wall', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(4000);
  const info = await page.evaluate(() => {
    const c = document.querySelector('#wallGrid .wall-card');
    const g = document.getElementById('wallGrid');
    const cs = getComputedStyle(c), gs = getComputedStyle(g);
    return {
      card: { h: cs.height, maxH: cs.maxHeight, display: cs.display, alignSelf: cs.alignSelf, overflow: cs.overflow, box: cs.boxSizing, font: cs.fontSize, line: cs.lineHeight },
      grid: { rows: gs.gridAutoRows, align: gs.alignItems, alignContent: gs.alignContent, h: gs.height },
      html: c.outerHTML.slice(0, 220),
    };
  });
  console.log(JSON.stringify(info, null, 2));
  await browser.close();
})();
