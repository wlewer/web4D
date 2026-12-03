/**
 * 控制台 :5180 运行时验收（精简后的 4DGS 主线 IA）。
 *
 * 断言：
 *  H1 代理底线：/api 通 :8001，模块库齐全（阴性对照：8000 会 500）
 *  H2 默认落地：/ → /wall，作品墙直接给出真实 4DGS 卡片网格
 *  H3 菜单精简：仅 4DGS（作品墙/播放器/真实 4DGS 资产库）+ 工具（资产实验室）；
 *     已删页面的文案不得残留；实验室不得是外链
 *  H4 实验室内嵌：/lab 同源 iframe（embed=1）保留侧栏；内嵌隐藏 ④作品墙与「返回主渲染器」
 *  H5 旧路由重定向：/studio /pipeline /registry /services → /wall；页面无未捕获异常
 *  H6 零外部请求（同源单入口）
 *  H7 截图取证
 *  H8 阴性对照：资产目录 500 时作品墙必须显式报错，不能静默空白
 *
 * 用法：node verify/check_host_ui.cjs
 */
const { chromium } = require('C:/Users/boston/.workbuddy/binaries/node/workspace/node_modules/playwright');
const fs = require('fs');
const path = require('path');

const BASE = 'http://127.0.0.1:5180';
const OUT = 'D:/HBuilderProjects/web4D/verify/out/audit';
const results = [];
const R = (id, name, ok, detail) => {
  results.push({ id, name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${name}${detail ? ' :: ' + detail : ''}`);
};

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader'],
  });
  const pageErrors = [];
  const requests = [];
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', (e) => pageErrors.push(String(e.message).slice(0, 200)));
  page.on('request', (r) => requests.push(r.url()));

  // H1
  const api = await page.request.get(`${BASE}/api/v1/modules`, { timeout: 10000 });
  const body = await api.json().catch(() => ({}));
  const keys = (body.items || []).map((i) => i.key);
  R('H1', '代理指向 :8001，模块库齐全（阴性对照：8000 会 500）',
    api.status() === 200 && (body.total || 0) >= 18
      && keys.includes('mesh-asset-library') && keys.includes('engine-stack-standard'),
    `http=${api.status()} total=${body.total}`);

  // H2 默认落地作品墙
  await page.goto(`${BASE}/`, { waitUntil: 'load', timeout: 30000 });
  await page.waitForTimeout(2500);
  const h2 = await page.evaluate(() => ({
    path: location.pathname,
    h1Count: document.querySelectorAll('h1').length,
    sectionTitles: document.querySelectorAll('section h2').length,
    cards: document.querySelectorAll('button[title]').length,
  }));
  R('H2', '默认落地 /wall，网格顶格（无重复页标题/分组标题）',
    h2.path === '/wall' && h2.h1Count === 0 && h2.sectionTitles === 0 && h2.cards >= 18,
    JSON.stringify(h2));

  // H3 菜单精简
  const h3 = await page.evaluate(() => {
    const nav = document.querySelector('nav');
    const links = [...(nav?.querySelectorAll('a') || [])];
    const labels = links.map((a) => (a.textContent || '').trim()).filter(Boolean);
    const text = nav?.textContent || '';
    return {
      labels,
      groupLabels: nav?.querySelectorAll('.uppercase').length ?? -1,
      removed: ['总览', '虚拟采集棚', '管线看板', '入口与服务'].filter((s) => text.includes(s)),
      externalLab: links.some((a) => (a.getAttribute('href') || '').includes('/engine/assets-lab.html')),
    };
  });
  R('H3', '菜单 8 条扁平（无分组标题），已删页面文案不残留、实验室不再外链',
    JSON.stringify(h3.labels) === JSON.stringify(['4DGS 作品墙', '4D 播放器', '真实 4DGS 资产库', '4D 资产提交', '资产实验室', '引擎与标准', '格式与调用', '技术台账'])
      && h3.groupLabels === 0 && h3.removed.length === 0 && !h3.externalLab,
    JSON.stringify(h3));

  // H4 实验室内嵌
  await page.goto(`${BASE}/lab`, { waitUntil: 'load', timeout: 30000 });
  await page.waitForTimeout(2500);
  const frame = page.frames().find((f) => f.url().includes('assets-lab.html'));
  const h4frame = frame ? await frame.evaluate(() => {
    const vis = (el) => !!el && getComputedStyle(el).display !== 'none';
    return {
      tabWall: vis(document.getElementById('tabWall')),
      tabsBar: getComputedStyle(document.querySelector('.tabs')).display,
      back: vis(document.querySelector('header a[href="index.html"]')),
    };
  }).catch(() => null) : null;
  const h4 = await page.evaluate(() => ({
    nav: document.querySelectorAll('nav a').length,
    outerTitles: document.querySelectorAll('h1').length,
    iframe: [...document.querySelectorAll('iframe')].map((f) => f.getAttribute('src'))[0] || '',
  }));
  R('H4', '/lab 同源内嵌保留侧栏；页签栏整体隐藏，不重复页标题',
    h4.nav === 8 && h4.outerTitles === 0 && h4.iframe.includes('assets-lab.html?embed=1')
      && !!h4frame && h4frame.tabWall === false && h4frame.tabsBar === 'none' && h4frame.back === false,
    JSON.stringify({ ...h4, h4frame }));

  // H5 旧路由重定向 + 无脚本异常
  const redirects = {};
  let registry = { path: '', hasStandard: false, buttons: 0 };
  let submitPage = { path: '', h1: '', hasDrop: false };
  for (const p of ['/studio', '/pipeline', '/registry', '/services', '/player', '/real4dgs', '/submit']) {
    await page.goto(`${BASE}${p}`, { waitUntil: 'load', timeout: 30000 });
    await page.waitForTimeout(p === '/registry' ? 1600 : 700);
    redirects[p] = await page.evaluate(() => location.pathname);
    if (p === '/registry') {
      registry = await page.evaluate(() => ({
        path: location.pathname,
        hasStandard: (document.body.textContent || '').includes('引擎选型'),
        buttons: document.querySelectorAll('button').length,
      }));
    }
    if (p === '/submit') {
      submitPage = await page.evaluate(() => ({
        path: location.pathname,
        h1: document.querySelector('h1')?.textContent || '',
        hasDrop: (document.body.textContent || '').includes('选择文件夹'),
      }));
    }
  }
  const docs = {};
  for (const p of ['/docs/engine', '/docs/format']) {
    await page.goto(`${BASE}${p}`, { waitUntil: 'load', timeout: 30000 });
    await page.waitForTimeout(800);
    docs[p] = await page.evaluate(() => ({
      path: location.pathname,
      h1: document.querySelector('h1')?.textContent || '',
      len: (document.body.textContent || '').length,
    }));
  }
  const docsOk = docs['/docs/engine'].path === '/docs/engine'
    && docs['/docs/engine'].h1.includes('引擎与标准') && docs['/docs/engine'].len > 800
    && docs['/docs/format'].path === '/docs/format'
    && docs['/docs/format'].h1.includes('格式与调用') && docs['/docs/format'].len > 800;
  R('H5', '旧路由重定向 /wall；技术台账/资料/4D 提交页可读；播放器/资产库无未捕获异常',
    redirects['/studio'] === '/wall' && redirects['/pipeline'] === '/wall'
      && redirects['/services'] === '/wall' && redirects['/registry'] === '/registry'
      && registry.hasStandard && registry.buttons >= 10 && docsOk
      && redirects['/player'] === '/player' && redirects['/real4dgs'] === '/real4dgs'
      && redirects['/submit'] === '/submit' && submitPage.h1.includes('4D 资产提交') && submitPage.hasDrop
      && pageErrors.length === 0,
    `redirects=${JSON.stringify(redirects)} registry=${JSON.stringify(registry)} docs=${JSON.stringify(docs)} errs=${JSON.stringify(pageErrors.slice(0, 3))}`);

  // H6 零外部请求
  const foreign = requests.filter((u) =>
    !u.startsWith(`${BASE}/`) && !u.startsWith('data:') && !u.startsWith('blob:') && !u.startsWith('about:'));
  R('H6', '零外部请求（同源单入口）', foreign.length === 0,
    `foreign=${foreign.length} total=${requests.length}`);

  // H7 截图
  await page.goto(`${BASE}/wall`, { waitUntil: 'load', timeout: 30000 });
  await page.waitForTimeout(1500);
  const shot = path.join(OUT, 'console-wall.png');
  await page.screenshot({ path: shot });
  R('H7', '作品墙截图取证', fs.statSync(shot).size > 30000, `png=${fs.statSync(shot).size}B`);

  // H8 阴性对照：目录 500 必须显式报错
  const broken = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await broken.route('**/api/v1/asset-catalog*', (route) =>
    route.fulfill({ status: 500, contentType: 'application/json', body: '{"detail":"boom"}' }));
  await broken.goto(`${BASE}/wall`, { waitUntil: 'load', timeout: 30000 });
  await broken.waitForTimeout(1200);
  const h8 = await broken.evaluate(() => document.body.textContent || '');
  R('H8', '阴性对照：目录 500 时显式报错而非空白', /加载失败/.test(h8) && /500/.test(h8),
    `tail="${h8.replace(/\s+/g, ' ').slice(-120)}"`);

  fs.writeFileSync(path.join(OUT, 'host-ui-check-report.json'), JSON.stringify(results, null, 1));
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} PASS`);
  await browser.close();
  process.exit(failed.length ? 1 : 0);
})();
