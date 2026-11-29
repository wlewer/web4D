/**
 * 宿主前端 :5180 运行时验收（菜单/页签/海报墙/代理红线）。
 *
 * 用法：NODE_PATH=/d/HBuilderProjects/web3D/node_modules node verify/check_host_ui.cjs
 *
 * 阴性对照：把 /models/compliant/INDEX.json 用 404 拦截，总览必须给出明确提示而非静默空白；
 * 代理若改回 8000，H1 的 /api 会 500 → 整页空 → H1/H2/H3 同时判红。
 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const BASE = 'http://127.0.0.1:5180';
const OUT = 'D:/HBuilderProjects/web4D/verify/out/audit';
const results = [];

function check(id, name, ok, detail) {
  results.push({ id, name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${name}${detail ? ' :: ' + detail : ''}`);
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader'],
  });
  const pageErrors = [];
  const requests = [];
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', e => pageErrors.push(String(e.message).slice(0, 200)));
  page.on('request', r => requests.push(r.url()));

  try {
    // H1 代理红线：:5180 -> :8001 通，且新台账两模块已在库中
    const api = await page.request.get(`${BASE}/api/v1/modules`, { timeout: 10000 });
    const body = await api.json().catch(() => ({}));
    const keys = (body.items || []).map(i => i.key);
    check('H1', '代理指向 :8001，后台 18 模块含网格资产库 / 引擎选型（阴性对照：8000 会 500）',
      api.status() === 200 && (body.total || 0) >= 18
      && keys.includes('mesh-asset-library') && keys.includes('engine-stack-standard'),
      `http=${api.status()} total=${body.total} newKeys=${keys.filter(k => k.startsWith('mesh-') || k.startsWith('engine-'))}`);

    // H2 技术台账：按阶段分组、默认落在引擎选型、详情完整
    await page.goto(`${BASE}/registry`, { waitUntil: 'load', timeout: 30000 });
    await page.waitForTimeout(1400);
    const h2 = await page.evaluate(() => {
      const text = document.body.textContent || '';
      const active = [...document.querySelectorAll('button')]
        .find(b => b.className.includes('bg-primary/20'));
      return {
        empty: text.includes('后台暂无模块记录'),
        landed: text.includes('已落地'), inDev: text.includes('开发中'),
        activeName: active?.textContent?.trim() || null,
        hasWebGPU: text.includes('WebGPU'), hasGltf: text.includes('glTF 2.0'),
        hasSpdx: text.includes('SPDX'), hasChangelog: text.includes('版本修复痕迹'),
        buttons: document.querySelectorAll('button').length,
      };
    });
    check('H2', '技术台账按阶段分组、默认选中「引擎选型与行业标准」且详情非空',
      !h2.empty && h2.landed && h2.inDev && /引擎选型与行业标准/.test(h2.activeName || '')
      && h2.hasWebGPU && h2.hasGltf && h2.hasSpdx && h2.hasChangelog && h2.buttons >= 18,
      JSON.stringify(h2));

    // H3 总览海报墙：6 张同源海报真加载出来，统计与入口齐全
    await page.goto(`${BASE}/`, { waitUntil: 'load', timeout: 30000 });
    await page.waitForFunction(
      () => document.querySelectorAll('section[aria-label="本地合规资产库"] img').length >= 6,
      { timeout: 12000 });
    await page.waitForTimeout(600);
    const h3 = await page.evaluate(() => {
      const sec = document.querySelector('section[aria-label="本地合规资产库"]');
      const imgs = [...(sec?.querySelectorAll('img') || [])];
      const text = sec?.textContent || '';
      return {
        imgs: imgs.length,
        loaded: imgs.filter(i => i.complete && i.naturalWidth === 480 && i.naturalHeight === 360).length,
        sameOrigin: imgs.filter(i => (i.getAttribute('src') || '').startsWith('/models/compliant/posters/')).length,
        stats: [text.includes('GLB 模型'), text.includes('本地海报'), text.includes('需 CC-BY 署名')],
        labLink: !!sec?.querySelector('a[href*="/engine/assets-lab.html"]'),
        registryLink: !!sec?.querySelector('a[href="/registry"]'),
      };
    });
    check('H3', '总览 6 张本地海报已加载、统计与两个入口齐全（空白区已利用）',
      h3.imgs === 6 && h3.loaded === 6 && h3.sameOrigin === 6
      && h3.stats.every(Boolean) && h3.labLink && h3.registryLink,
      JSON.stringify(h3));

    // H4 侧栏分组与资产实验室入口
    const h4 = await page.evaluate(() => {
      const nav = document.querySelector('nav');
      const text = nav?.textContent || '';
      const links = [...(nav?.querySelectorAll('a') || [])];
      return {
        groups: [text.includes('工作流'), text.includes('资料与工具')],
        links: links.length,
        lab: links.some(a => (a.getAttribute('href') || '').includes('/engine/assets-lab.html')),
        services: links.some(a => (a.getAttribute('href') || '') === '/services'),
        portNote: (document.body.textContent || '').includes('唯一入口 :5180'),
        noLegacyPort: !(document.body.textContent || '').includes('引擎 :3001'),
      };
    });
    check('H4', '菜单分组 + 资产实验室 / 入口与服务 + 单入口文案（旧端口文案必须消失）',
      h4.groups.every(Boolean) && h4.links >= 7 && h4.lab && h4.services && h4.portNote && h4.noLegacyPort,
      JSON.stringify(h4));

    // H5 其余页面无脚本异常（代理修复前这些页面各有 4~8 个 pageerror）
    for (const p of ['/player', '/pipeline', '/studio']) {
      await page.goto(`${BASE}${p}`, { waitUntil: 'load', timeout: 30000 });
      await page.waitForTimeout(900);
    }
    check('H5', '播放器 / 管线看板 / 采集棚无未捕获异常', pageErrors.length === 0,
      `pageErrors=${JSON.stringify(pageErrors.slice(0, 3))}`);

    // H6 运行时零外部请求
    // 单入口后不再允许任何「额外放行」的旧端口：所有请求必须是 5180 同源
    const foreign = requests.filter(u =>
      !u.startsWith(`${BASE}/`)
      && !u.startsWith('data:') && !u.startsWith('blob:') && !u.startsWith('about:'));
    check('H6', '宿主前端零外部请求（海报为同源静态资源）', foreign.length === 0,
      `foreign=${foreign.length} total=${requests.length} sample=${JSON.stringify(foreign.slice(0, 6))}`);

    // H7 截图取证
    await page.goto(`${BASE}/`, { waitUntil: 'load', timeout: 30000 });
    await page.waitForTimeout(900);
    await page.screenshot({ path: path.join(OUT, 'host-dashboard-posters.png') });
    const png = fs.readFileSync(path.join(OUT, 'host-dashboard-posters.png'));
    check('H7', '总览海报墙截图取证', png.length > 30000, `png=${png.length}B`);

    // H8 阴性对照：索引 404 时必须给明确提示，不能静默空白
    const broken = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await broken.route('**/models/compliant/INDEX.json', route =>
      route.fulfill({ status: 404, contentType: 'application/json', body: '{"detail":"missing"}' }));
    await broken.goto(`${BASE}/`, { waitUntil: 'load', timeout: 30000 });
    await broken.waitForTimeout(900);
    const h8 = await broken.evaluate(() =>
      (document.querySelector('section[aria-label="本地合规资产库"]')?.textContent || ''));
    check('H8', '阴性对照：索引缺失时显示明确错误提示而非空白',
      /资产索引未就绪/.test(h8) && /HTTP 404/.test(h8) && /attach_posters/.test(h8),
      `hint="${h8.replace(/\s+/g, ' ').slice(-140)}"`);
    await broken.close();
  } catch (e) {
    check('H0', '探针执行', false, String(e && e.stack || e).slice(0, 600));
  } finally {
    await browser.close();
  }

  const passed = results.filter(r => r.ok).length;
  fs.writeFileSync(path.join(OUT, 'host-ui-check-report.json'),
    JSON.stringify({ at: new Date().toISOString(), passed, total: results.length, results, pageErrors }, null, 2), 'utf8');
  console.log(`\n${passed}/${results.length} -> ${path.join(OUT, 'host-ui-check-report.json')}`);
  process.exit(passed === results.length ? 0 : 1);
})();
