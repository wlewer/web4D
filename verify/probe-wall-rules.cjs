const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto('http://127.0.0.1:5180/engine/assets-lab.html#wall', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(4000);
  const info = await page.evaluate(() => {
    const g = document.getElementById('wallGrid');
    const c = document.querySelector('#wallGrid .wall-card');
    const out = [];
    for (const sheet of document.styleSheets) {
      let rules; try { rules = sheet.cssRules; } catch { continue; }
      for (const r of rules) {
        if (!r.selectorText) continue;
        if (/wall-card|wall-grid|^button\b|button\s*\{/.test(r.selectorText) && /height|aspect|align|display|grid/.test(r.style.cssText)) {
          out.push(r.selectorText + ' { ' + r.style.cssText.slice(0, 160) + ' }');
        }
      }
    }
    return { rows: getComputedStyle(g).gridTemplateRows, cardH: getComputedStyle(c).height, rules: out.slice(0, 20) };
  });
  console.log(JSON.stringify(info, null, 2));
  await browser.close();
})();
