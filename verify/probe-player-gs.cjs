/**
 * P0 接线验收：Player.tsx 是否真的把 4DGS 注册成 (view,time) 渲染源。
 *
 * 防假绿设计：
 *  - 跨源 iframe 用 page.frames() + frame.evaluate 取证，不用 contentDocument
 *  - React 受控 range 必须用原生 setter 触发 onChange（直接 el.value= 不会更新 React tracker）
 *  - 明确断言「宿主出现『已就绪』时，iframe 的 pointCount 已经是 120000」
 *  - 相机位移基线取模型加载完成之后，不能把「加载完成导致的相机复位」当成视角驱动
 */
const { chromium } = require('C:/Users/boston/.workbuddy/binaries/node/workspace/node_modules/playwright');
const OUT = 'D:/HBuilderProjects/web4D/verify';
const URL_ = 'http://127.0.0.1:5180/player';
const GS_ORIGIN = 'http://127.0.0.1:5180/engine';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// React 受控 input 必须用原型 setter，否则 onChange 不触发
function SET_RANGE(el, v) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(el, String(v));
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

(async () => {
  const browser = await chromium.launch({
    headless: false, channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
  });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  // 抓宿主收到的原始 viewer 消息：ready 回执里的 pointCount 才是权威值，
  // DOM 上的 #pointCount 由 App 统计循环延迟刷新，不能当模型就绪判据。
  await ctx.addInitScript(() => {
    window.__gsMsgs = [];
    window.addEventListener('message', (e) => {
      const d = e.data;
      if (d && d.__web4d === 'viewer') window.__gsMsgs.push({ at: Date.now(), ...d });
    });
  });
  const page = await ctx.newPage();
  const errs = [], r404 = [], popups = [], external = [], preexisting = [];
  const ALLOWED = ['http://127.0.0.1:5180', GS_ORIGIN];
  page.on('console', m => {
    if (m.type() !== 'error') return;
    const s = m.text();
    const loc = (m.location() || {}).url || '';
    if (/api\//.test(s) || /api\//.test(loc) || /AxiosError/.test(s) ||
        (/Failed to load resource/.test(s) && /\/api\//.test(loc))) {
      preexisting.push('api: ' + s.slice(0, 80) + ' @ ' + loc);
      return;
    }
    errs.push(s.slice(0, 240) + ' @ ' + loc);
  });
  page.on('pageerror', e => {
    const s = String(e);
    if (/AxiosError|api\//.test(s)) { preexisting.push('api: ' + s.slice(0, 80)); return; }
    errs.push('pageerror: ' + s.slice(0, 240));
  });
  page.on('response', r => {
    if (r.status() !== 404) return;
    if (r.url().includes('/api/')) { preexisting.push('404-api: ' + r.url()); return; }
    r404.push(r.url());
  });
  page.on('popup', p => popups.push(p.url()));
  page.on('request', r => {
    const u = r.url();
    if (!ALLOWED.some(o => u.startsWith(o))) {
      if (u.includes('fonts.googleapis.com') || u.includes('fonts.gstatic.com')) {
        preexisting.push('font: ' + u);
      } else external.push(u);
    }
  });

  const gsFrame = () => page.frames().find(f => f.url().includes('embed=1')) || null;
  const framePoints = async () => {
    const f = gsFrame();
    if (!f) return null;
    try { return await f.evaluate(() => document.getElementById('pointCount')?.textContent ?? null); }
    catch { return null; }
  };
  const frameState = async () => {
    const f = gsFrame();
    if (!f) return null;
    try {
      return await f.evaluate(() => {
        const cm = window.gaussianApp?.getCameraManager?.();
        const cam = cm?.getCamera?.();
        return {
          embed: document.body.classList.contains('embed'),
          t: document.getElementById('timeValue')?.textContent,
          points: document.getElementById('pointCount')?.textContent,
          status: document.getElementById('statusLine')?.textContent,
          canvases: document.querySelectorAll('canvas').length,
          camPos: cam ? Array.from(cam.positionV).map(x => +x.toFixed(3)) : null,
          panelHidden: getComputedStyle(document.getElementById('sidePanel')).display,
        };
      });
    } catch { return null; }
  };
  const parentReady = () => page.evaluate(() => document.body.innerText.includes('4DGS 已就绪'));

  await page.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForTimeout(2000);
  const buttons = await page.locator('.glass.inline-flex button').allTextContents();
  console.log('[sources]', JSON.stringify(buttons));
  await page.screenshot({ path: `${OUT}/player-gs-0-proc.png` });

  // 切到 4DGS 渲染源
  await page.getByRole('button', { name: '4DGS 高斯渲染' }).click();
  await page.waitForSelector('iframe[title="4DGS 高斯渲染源"]', { timeout: 15000 });

  // 边加载边采样：宿主首次 ready 时，iframe 模型必须已加载完（假绿阴性对照）
  let firstReadyPoints = null;
  let sawLoadingWithZero = false;
  const start = Date.now();
  while (Date.now() - start < 90000) {
    const pts = await framePoints();
    const ready = await parentReady();
    if (ready && firstReadyPoints === null) firstReadyPoints = pts;
    if (!ready && pts === '0') sawLoadingWithZero = true;
    if (pts === '120000' && ready) break;
    await sleep(250);
  }
  const msgs = await page.evaluate(() => window.__gsMsgs || []);
  const readyMsgs = msgs.filter(m => m.type === 'ready');
  console.log('[ready-gate] firstReadyDOM=%s sawLoadingWithZero=%s readyPayloads=%s',
    firstReadyPoints, sawLoadingWithZero, JSON.stringify(readyMsgs));
  // 阴性对照：宿主在模型加载途中必须保持「连接中」，且每条 ready 都携带真实点数
  const noFalseReady = readyMsgs.length > 0 &&
    readyMsgs.every(m => m.pointCount === 120000) && sawLoadingWithZero;

  const iframeInfo = await page.evaluate(() => {
    const f = document.querySelector('iframe[title="4DGS 高斯渲染源"]');
    const c = document.querySelector('.canvas-full');
    return {
      src: f?.src,
      canvasVisibility: c ? getComputedStyle(c).visibility : null,
      iframeBox: f ? { w: f.clientWidth, h: f.clientHeight } : null,
    };
  });
  console.log('[iframe   ]', JSON.stringify(iframeInfo));

  await sleep(800);
  const s0 = await frameState();
  console.log('[frame-0  ]', JSON.stringify(s0));
  await page.screenshot({ path: `${OUT}/player-gs-1-embedded.png` });

  // 宿主时间轴驱动：暂停后拖到 2.0s（GS_LOOP=4 → 归一化 t=0.5）
  await page.getByRole('button', { name: '⏸ 暂停' }).click();
  await sleep(250);
  await page.locator('input[aria-label="播放时间轴"]').evaluate(SET_RANGE, 2);
  await sleep(900);
  const s1 = await frameState();
  const hostTime = await page.locator('input[aria-label="播放时间轴"]').inputValue();
  console.log('[frame-1  ]', JSON.stringify(s1), 'hostTime=' + hostTime);

  // 宿主视角轴驱动：视角滑块拉到 0.25（90°）
  await page.locator('input[aria-label="4DGS 视角轴"]').evaluate(SET_RANGE, 0.25);
  await sleep(1600);
  const s2 = await frameState();
  const hostView = await page.locator('input[aria-label="4DGS 视角轴"]').inputValue();
  console.log('[frame-2  ]', JSON.stringify(s2), 'hostView=' + hostView);
  await page.screenshot({ path: `${OUT}/player-gs-2-time-view.png` });

  // 自动环绕：勾选后视角读数持续变大
  const beforeAuto = Number(await page.locator('input[aria-label="4DGS 视角轴"]').inputValue());
  await page.getByLabel('自动环绕').check();
  await sleep(2200);
  const afterAuto = Number(await page.locator('input[aria-label="4DGS 视角轴"]').inputValue());
  console.log('[auto     ]', beforeAuto, '->', afterAuto);
  await page.getByLabel('自动环绕').uncheck();

  const dist = (a, b) => Math.hypot(...b.map((v, i) => v - a[i]));
  const camMoved = s0?.camPos && s2?.camPos && dist(s0.camPos, s2.camPos) > 1;
  // 90° 环绕的判据：x 从 ~0 变到 ~4.2，z 从 ~4.2 变到 ~0
  const orbit90 = s2?.camPos && Math.abs(s2.camPos[0]) > 2 && Math.abs(s2.camPos[2]) < 1;

  const passes = {
    fourSources: buttons.length === 4 && buttons.some(b => b.includes('4DGS')),
    noNewTab: popups.length === 0,
    iframeEmbedded: !!iframeInfo.src && iframeInfo.src.includes('embed=1') &&
      iframeInfo.canvasVisibility === 'hidden' && iframeInfo.iframeBox.w > 200,
    noFalseReady,
    frameReady: !!s0 && s0.embed && s0.canvases === 1 &&
      s0.panelHidden === 'none' && s0.points === '120000',
    timeDriven: s1?.t === '0.500' && Number(hostTime) === 2,
    viewDriven: !!camMoved && !!orbit90,
    autoOrbit: afterAuto > beforeAuto + 0.01,
    clean: errs.length === 0 && r404.length === 0 && external.length === 0,
  };
  console.log('[verdict  ]', JSON.stringify(passes));
  if (errs.length) console.log('[errors   ]', errs.slice(0, 8).join(' | '));
  if (r404.length) console.log('[404      ]', r404.slice(0, 8).join(' | '));
  if (external.length) console.log('[extern   ]', external.slice(0, 8).join(' | '));
  console.log('[preexist ] %d 条（旧有：后端 API 未对齐 / Google Fonts CDN，非本轮引入）: %s',
    preexisting.length, [...new Set(preexisting)].slice(0, 5).join(' | '));

  await browser.close();
  process.exit(Object.values(passes).every(Boolean) ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
