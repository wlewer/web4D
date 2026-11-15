// 验证 Player 自研引擎源（gs）能本地真渲染婚礼HQ/火箭HQ：
// 点「自研 4DGS 引擎」→ iframe src 应为 :3001?model=hq&embed=1（默认），
// 切换下拉为 rocket → iframe src 应为 :3001?model=rocket&embed=1。
const { chromium } = require('playwright');

(async () => {
  const out = { checks: [], errors: [] };
  const browser = await chromium.launch({
    headless: true, channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('console', (m) => { if (m.type() === 'error') out.errors.push(m.text().slice(0, 160)); });

  await page.goto('http://127.0.0.1:5180/player', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(1500);

  // 点自研引擎按钮
  const btn = page.locator('button', { hasText: '自研 4DGS 引擎' }).first();
  await btn.click({ timeout: 8000 });
  await page.waitForTimeout(2500);

  const gsFrame = page.locator('iframe[title="4DGS 高斯渲染源"]').first();
  const srcDefault = await gsFrame.getAttribute('src').catch(() => null);
  out.checks.push({ name: 'gs默认=hq', ok: !!srcDefault && srcDefault.includes('model=hq') && srcDefault.includes(':3001'), src: srcDefault });

  // 切换下拉到 rocket
  const sel = page.locator('select[aria-label="4DGS 资产"]').first();
  await sel.selectOption('rocket', { timeout: 8000 });
  await page.waitForTimeout(2500);
  const gsFrame2 = page.locator('iframe[title="4DGS 高斯渲染源"]').first();
  const srcRocket = await gsFrame2.getAttribute('src').catch(() => null);
  out.checks.push({ name: 'gs切火箭=rocket', ok: !!srcRocket && srcRocket.includes('model=rocket') && srcRocket.includes(':3001'), src: srcRocket });

  await page.screenshot({ path: 'verify/player-gs-rocket.png' }).catch(() => {});
  await sel.selectOption('hq', { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(2000);
  await page.screenshot({ path: 'verify/player-gs-hq.png' }).catch(() => {});

  out.allPass = out.checks.every((c) => c.ok);
  // 过滤 WebGPU 缺失类噪声（沙箱无 GPU）
  out.realErrors = out.errors.filter((e) => !/WebGPU|adapter|GPUAdapter|xr-spatial|permissions/i.test(e));
  console.log(JSON.stringify(out, null, 2));
  await browser.close();
  process.exit(out.allPass ? 0 : 1);
})();
