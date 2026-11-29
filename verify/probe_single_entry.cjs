/**
 * web4D 单入口 · 运行时取证探针
 *
 * 目标：证明对外只有 :5180 一个地址，且 /engine /dv /gracia /api 都能真跑。
 * 用法：NODE_PATH=/d/HBuilderProjects/web3D/node_modules node verify/probe_single_entry.cjs
 *
 * 阴性对照：把 frontend/src/lib/endpoints.ts 的 MOUNTS 改回裸端口 URL，
 * E2 / E7 / E8 必须变红；把 vite.config.ts 的 singleEntryPlugin() 去掉，E3~E6 必须变红。
 *
 * 环境限制：无头 SwiftShader 无真 WebGPU，本探针只验「接线 + 资源 + DOM」，
 * 不把「画布有没有出图」当线上事实；真 splat 需桌面 Chrome。
 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const OUT = 'D:/HBuilderProjects/web4D/verify/out/audit';
const HOST = 'http://127.0.0.1:5180';
// 旧栈端口：出现任意一个都算「浏览器还在访问别的端口」
const LEGACY_PORTS = [':3001', ':3002', ':3003', ':5173', ':5174', ':8000'];

const results = [];
function check(id, name, ok, detail) {
  results.push({ id, name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${name}${detail ? ' :: ' + detail : ''}`);
}

function originOf(url) {
  try {
    const u = new URL(url);
    // blob: / data: / about: 的 origin 是字符串 "null"，不是外部域，别误判
    return (u.protocol === 'http:' || u.protocol === 'https:') ? u.origin : null;
  } catch { return null; }
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader'],
  });

  const requests = [];
  const badResponses = [];
  const pageErrors = [];
  const consoleErrors = [];
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  ctx.on('request', r => requests.push(r.url()));
  const page = await ctx.newPage();
  page.on('pageerror', e => pageErrors.push(String(e.message).slice(0, 220)));
  page.on('response', r => {
    if (r.status() >= 400) badResponses.push(`${r.status()} ${r.url().slice(0, 140)}`);
  });
  page.on('console', m => {
    if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 220));
  });

  try {
    // ---- E1 控制台首页 ----
    await page.goto(HOST + '/', { waitUntil: 'networkidle', timeout: 45000 });
    const e1 = await page.evaluate(() => ({
      title: document.title,
      nav: document.querySelectorAll('aside a').length,
      body: document.body.innerText.slice(0, 120),
    }));
    await page.screenshot({ path: path.join(OUT, 'single-entry-console.png') });
    check('E1', '控制台首页经 5180 正常加载',
      e1.nav >= 5 && e1.body.length > 20,
      `nav=${e1.nav} title="${e1.title}"`);

    // ---- E2 唯一对外端口：所有网络请求都落在 5180 ----
    const foreign = requests.filter(u => {
      const o = originOf(u);
      return o && o !== HOST;
    });
    const legacy = requests.filter(u => LEGACY_PORTS.some(p => u.includes(p)));
    check('E2', '浏览器只访问 5180，零旧端口 / 零外部域',
      foreign.length === 0 && legacy.length === 0,
      `requests=${requests.length} foreign=${foreign.length} legacy=${legacy.length} ` +
      `sample=${JSON.stringify([...foreign, ...legacy].slice(0, 3))}`);

    // ---- E3 自研引擎 /engine ----
    await page.goto(HOST + '/engine/?model=proc', { waitUntil: 'load', timeout: 45000 });
    await page.waitForTimeout(2500);
    const e3 = await page.evaluate(() => ({
      canvas: !!document.getElementById('canvas'),
      app: !!document.getElementById('app'),
      scripts: [...document.scripts].filter(s => s.src).map(s => s.getAttribute('src')),
    }));
    await page.screenshot({ path: path.join(OUT, 'single-entry-engine.png') });
    check('E3', '/engine 页面与 TS 模块经 5180 加载',
      e3.canvas && e3.app && e3.scripts.every(s => s.startsWith('/engine/')),
      `canvas=${e3.canvas} scripts=${JSON.stringify(e3.scripts)}`);

    // ---- E4 资产实验室 /engine/assets-lab.html ----
    await page.goto(HOST + '/engine/assets-lab.html', { waitUntil: 'load', timeout: 45000 });
    await page.waitForFunction(() => !!window.__assetsLabDebug, { timeout: 20000 });
    await page.waitForTimeout(1200);
    const e4 = await page.evaluate(() => ({
      count: window.__assetsLabDebug.list().length,
      posters: document.querySelectorAll('img.poster').length,
      current: window.__assetsLabDebug.state?.current ?? null,
    }));
    await page.screenshot({ path: path.join(OUT, 'single-entry-lab.png') });
    check('E4', '资产实验室海报网格经 /engine 可用',
      e4.count === 15 && e4.posters >= 10,
      `assets=${e4.count} posters=${e4.posters} current=${e4.current}`);

    // ---- E5 4DV 原厂镜像 /dv ----
    const dvErrorsBefore = badResponses.length;
    await page.goto(HOST + '/dv/viewer/wedding?nowheel&lang=en&showdemo=4dv&autostart=1',
      { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForTimeout(3500);
    // 原厂页面绝大多数资源是 <link rel=modulepreload>，不能只数 <script src>
    const e5 = await page.evaluate(() => {
      const refs = [
        ...[...document.scripts].filter(s => s.src).map(s => s.getAttribute('src')),
        ...[...document.querySelectorAll('link[rel="modulepreload"]')].map(l => l.getAttribute('href')),
      ].filter(Boolean);
      return {
        refs: refs.length,
        badRefs: refs.filter(r => !r.startsWith('/dv/')).slice(0, 6),
        prefixed: refs.every(r => r.startsWith('/dv/')),
        auto: document.documentElement.innerHTML.includes('tryClick'),
      };
    });
    await page.screenshot({ path: path.join(OUT, 'single-entry-dv.png') });
    const dvBad = badResponses.slice(dvErrorsBefore);
    check('E5', '/dv 原厂页面资源全同源且无 404',
      e5.refs >= 10 && e5.prefixed && e5.auto && dvBad.length === 0,
      `refs=${e5.refs} prefixed=${e5.prefixed} badRefs=${JSON.stringify(e5.badRefs)} ` +
      `auto=${e5.auto} bad=${JSON.stringify(dvBad.slice(0, 3))}`);

    // ---- E6 Gracia 原厂镜像 /gracia ----
    const grErrorsBefore = badResponses.length;
    await page.goto(HOST + '/gracia/', { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForTimeout(2500);
    const e6 = await page.evaluate(() => {
      const im = document.querySelector('script[type="importmap"]');
      let ok = false;
      try { ok = Object.values(JSON.parse(im?.textContent || '{}').imports || {}).every(v => v.startsWith('/gracia/')); } catch { /* 判红 */ }
      return { hasImportmap: !!im, prefixed: ok, canvas: !!document.querySelector('canvas') };
    });
    await page.screenshot({ path: path.join(OUT, 'single-entry-gracia.png') });
    const grBad = badResponses.slice(grErrorsBefore);
    check('E6', '/gracia importmap 全部指向同源前缀',
      e6.hasImportmap && e6.prefixed && grBad.length === 0,
      `importmap=${e6.hasImportmap} prefixed=${e6.prefixed} canvas=${e6.canvas} bad=${JSON.stringify(grBad.slice(0, 3))}`);

    // ---- E7 /player 的自研引擎 iframe 同源 ----
    await page.goto(HOST + '/player', { waitUntil: 'load', timeout: 45000 });
    await page.waitForTimeout(1500);
    const e7 = await page.evaluate(() => {
      const btns = [...document.querySelectorAll('button')];
      const gs = btns.find(b => (b.textContent || '').includes('自研 4DGS 引擎'));
      if (gs) gs.click();
      return { clicked: !!gs };
    });
    await page.waitForTimeout(1800);
    const e7b = await page.evaluate(() =>
      [...document.querySelectorAll('iframe')].map(f => f.getAttribute('src')));
    check('E7', '播放器 gs 源 iframe 指向 /engine（非 :3001）',
      e7.clicked && e7b.some(s => s && s.startsWith('/engine/')) && !e7b.some(s => s && s.includes(':3001')),
      `clicked=${e7.clicked} iframes=${JSON.stringify(e7b)}`);

    // ---- E8 原厂借壳 iframe 也同源 ----
    // React 状态更新是异步的：必须在每次点击后分开等待再读 iframe，
    // 否则同一次 evaluate 里同步读到的还是上一次的 src（旧探针在这里假红）。
    const clickAndRead = async (label) => {
      await page.evaluate((l) => {
        const b = [...document.querySelectorAll('button')].find(x => (x.textContent || '').includes(l));
        if (b) b.click();
      }, label);
      await page.waitForTimeout(1000);
      return await page.evaluate(() =>
        [...document.querySelectorAll('iframe')].map(f => f.getAttribute('src')).filter(Boolean));
    };
    const dvSrc = await clickAndRead('4DV 火箭');
    const grSrc = await clickAndRead('Gracia 时装');
    const allSrc = [...dvSrc, ...grSrc];
    check('E8', '原厂借壳 iframe 指向 /dv、/gracia（非 3002/3003）',
      dvSrc.some(s => s.startsWith('/dv/')) && grSrc.some(s => s.startsWith('/gracia/')) &&
      !allSrc.some(s => /:300[123]/.test(s)),
      `dv=${JSON.stringify(dvSrc)} gracia=${JSON.stringify(grSrc)}`);

    // ---- E9 后端经 5180 代理 ----
    const api = await page.evaluate(async () => {
      const r = await fetch('/api/v1/modules');
      const d = await r.json();
      return { status: r.status, total: d.total };
    });
    check('E9', '/api 经 5180 代理拿到后台台账',
      api.status === 200 && api.total >= 18,
      `status=${api.status} modules=${api.total}`);

    // ---- E10 全局无脚本异常 ----
    // 无头 SwiftShader 下 WebGPU 初始化会打 error，属已知环境限制；
    // 另一条已知良性：vite client 对回环 24678（middlewareMode 的 HMR 默认口，
    // 服务端已 ws:false 禁用）的连接失败 —— 客户端收到 refused 后静默等待，
    // 不会重载页面；生产构建根本没有这段客户端代码。
    // 这里只要求没有「找不到模块 / 404 资源」这类接线异常。
    const isKnownBenign = t =>
      /No WebGPU adapter|WebGPU adapter not available/i.test(t) ||
      (/WebSocket connection/i.test(t) && /24678/.test(t) && /ERR_CONNECTION_REFUSED|handshake/i.test(t));
    const wiringErrors = [...pageErrors, ...consoleErrors]
      .filter(t => /Failed to (load|fetch)|404|net::ERR|Cannot find module|Unexpected token/i.test(t))
      .filter(t => !isKnownBenign(t));
    check('E10', '无接线级脚本异常（404 / 模块解析失败）',
      wiringErrors.length === 0,
      `pageErrors=${pageErrors.length} consoleErrors=${consoleErrors.length} wiring=${JSON.stringify(wiringErrors.slice(0, 3))}`);

    // ---- E12 宿主能力清单端点（插件化规范 §4）----
    // 任何宿主系统（未来的 web3D）应能不加载页面就发现挂载与协议版本。
    const manifest = await page.evaluate(async () => {
      const r = await fetch('/web4d-manifest.json');
      let d = null;
      try { d = await r.json(); } catch { /* 不是 JSON 会在判据里红 */ }
      return { status: r.status, d };
    });
    const m = manifest.d || {};
    const mountsOk = m.mounts && m.mounts.engine === '/engine' && m.mounts.dv === '/dv' && m.mounts.gracia === '/gracia';
    check('E12', '/web4d-manifest.json 宿主可发现挂载/协议版本/SDK 路径',
      manifest.status === 200 && m.name === 'web4d' && m.kind === 'engine-host' &&
      mountsOk && typeof m.protocolVersion === 'number' && typeof m.engineVersion === 'string' &&
      !!(m.embed && m.embed.sdk),
      `status=${manifest.status} proto=${m.protocolVersion} engine=${m.engineVersion} mounts=${JSON.stringify(m.mounts)}`);

    // ---- E11 全会话零外链（E2 只覆盖首页，这里覆盖 /engine /dv /gracia 全部页面）----
    // 已知良性例外：127.0.0.1:24678 是 vite client 对「已被 ws:false 禁用」的
    // middlewareMode HMR 默认口的回环探测，不是任何外部域或项目端口；
    // 请求失败后客户端静默等待，页面稳定（E3/E4 的加载与截图可证）。
    const foreignAll = requests.filter(u => {
      const o = originOf(u);
      if (!o || o === HOST) return false;
      if (/^http:\/\/127\.0\.0\.1:2467\d\//.test(u)) return false;
      return true;
    });
    const legacyAll = requests.filter(u => LEGACY_PORTS.some(p => u.includes(p)));
    check('E11', '整个会话零外部域 / 零旧端口请求',
      foreignAll.length === 0 && legacyAll.length === 0,
      `requests=${requests.length} foreign=${foreignAll.length} legacy=${legacyAll.length} ` +
      `sample=${JSON.stringify([...foreignAll, ...legacyAll].slice(0, 4))}`);
  } catch (err) {
    check('FATAL', '探针执行异常', false, String(err).slice(0, 400));
  } finally {
    await browser.close();
  }

  const report = {
    ts: new Date().toISOString(), host: HOST, results,
    requests: requests.length, foreign: requests.filter(u => originOf(u) && originOf(u) !== HOST).length,
    badResponses: badResponses.slice(0, 30), pageErrors: pageErrors.slice(0, 20),
    consoleErrors: consoleErrors.slice(0, 20),
  };
  fs.writeFileSync(path.join(OUT, 'single-entry-runtime-report.json'),
    JSON.stringify(report, null, 2));
  const fails = results.filter(r => !r.ok).map(r => r.id);
  console.log(fails.length ? `FAIL: ${fails.join(' | ')}` : `ALL PASS (${results.length}/${results.length})`);
  if (fails.length) process.exitCode = 1;
})();
