/**
 * UI 盘点取证：把当前几个界面实拍下来，定位「空菜单 / 页签 / 网格列表」。
 * 只读，不改任何产品代码。
 *   NODE_PATH=/d/HBuilderProjects/web3D/node_modules node verify/probe_ui_inventory.cjs
 */
const { chromium } = require('playwright');
const fs = require('fs');
const OUT = 'D:/HBuilderProjects/web4D/verify/out/audit';

const TARGETS = [
  { id: 'lab', url: 'http://127.0.0.1:5180/engine/assets-lab.html', wait: 3500 },
  { id: 'viewer', url: 'http://127.0.0.1:5180/engine/index.html', wait: 2500 },
  { id: 'dashboard', url: 'http://127.0.0.1:5180/', wait: 1800 },
  { id: 'registry', url: 'http://127.0.0.1:5180/registry', wait: 1800 },
  { id: 'player', url: 'http://127.0.0.1:5180/player', wait: 2200 },
  { id: 'pipeline', url: 'http://127.0.0.1:5180/pipeline', wait: 1500 },
  { id: 'studio', url: 'http://127.0.0.1:5180/studio', wait: 2200 },
];

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader'],
  });
  for (const t of TARGETS) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errs = [];
    page.on('pageerror', e => errs.push(String(e.message).slice(0, 160)));
    try {
      await page.goto(t.url, { waitUntil: 'load', timeout: 25000 });
      await page.waitForTimeout(t.wait);
      const file = `${OUT}/ui-${t.id}.png`;
      await page.screenshot({ path: file, fullPage: false });
      const info = await page.evaluate(() => ({
        title: document.title,
        buttons: document.querySelectorAll('button').length,
        navLinks: document.querySelectorAll('nav a').length,
        imgs: document.querySelectorAll('img').length,
        canvases: document.querySelectorAll('canvas').length,
        h1: document.querySelector('h1')?.textContent?.trim().slice(0, 60) ?? null,
        emptyish: [...document.querySelectorAll('section, .glass, .panel-section')]
          .filter(el => el.textContent.trim().length < 12).length,
      }));
      console.log(`${t.id}\t${file}\t${JSON.stringify(info)}\terrs=${errs.length}`);
    } catch (e) {
      console.log(`${t.id}\tERROR ${String(e.message).slice(0, 160)}`);
    }
    await page.close();
  }
  await browser.close();
})();
