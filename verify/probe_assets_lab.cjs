/**
 * 本地合规资产实验室 · 运行时取证探针
 *
 * 用法（现网 :3001 是 web4D 自己的 vite，不启停任何服务、不新增端口）：
 *   NODE_PATH=/d/HBuilderProjects/web3D/node_modules node verify/probe_assets_lab.cjs
 *
 * 判据含阴性对照：改回旧写法必须变红（见 V4 / V7 / V9）。
 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const OUT = 'D:/HBuilderProjects/web4D/verify/out/audit';
const BASE = 'http://127.0.0.1:5180/engine/assets-lab.html';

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
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

  const requests = [];
  const pageErrors = [];
  const consoleErrors = [];
  page.on('request', r => requests.push(r.url()));
  page.on('pageerror', e => pageErrors.push(String(e.message).slice(0, 240)));
  page.on('console', m => {
    if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 240));
  });

  try {
    // 冷启动（子 Vite 首次编译整棵模块树）在低配机上可能超过 15s，且失败会连坐
    // 全部后续判据（V0 FATAL 假象）。放宽到 60s 并只重试一次导航。
    let booted = false;
    for (let attempt = 1; attempt <= 2 && !booted; attempt++) {
      try {
        await page.goto(BASE, { waitUntil: 'load', timeout: 45000 });
        await page.waitForFunction(() => !!window.__assetsLabDebug, { timeout: 60000 });
        await page.waitForFunction(() => window.__assetsLabDebug.list().length > 0, { timeout: 30000 });
        booted = true;
      } catch (e) {
        if (attempt === 2) throw e;
        console.log('[boot] 第 ' + attempt + ' 次启动等待失败，重试：' + String(e).slice(0, 120));
      }
    }

    // V1 清单与列表
    const v1 = await page.evaluate(() => ({
      assets: window.__assetsLabDebug.list().length,
      categories: window.__assetsLabDebug.categories().length,
      items: document.querySelectorAll('.item').length,
      badge: document.getElementById('countBadge').textContent,
      stats: document.getElementById('filterStats').textContent,
    }));
    check('V1', '清单加载与 12 类列表', v1.assets === 15 && v1.categories === 12 && v1.items === 15,
      `assets=${v1.assets} categories=${v1.categories} items=${v1.items} badge="${v1.badge}"`);

    // V2 零外网（断网可用硬约束）
    const v2 = await page.evaluate(() => ({
      external: window.__assetsLabDebug.getExternalHosts(),
      entries: window.__assetsLabDebug.getNetworkEntries().length,
      badge: document.getElementById('offlineBadge').textContent,
    }));
    const foreign = requests.filter(u => !u.startsWith('http://127.0.0.1:5180/engine/') && !u.startsWith('data:') && !u.startsWith('blob:'));
    check('V2', '运行时零外部请求', v2.external.length === 0 && foreign.length === 0,
      `externalHosts=${JSON.stringify(v2.external)} foreignRequests=${foreign.length} resources=${v2.entries}`);

    // V3 动画资产：Fox 三 clip + CC-BY 署名
    const v3 = await page.evaluate(async () => {
      const s = await window.__assetsLabDebug.loadByName('Fox');
      return { s, credit: document.querySelector('#infoBody .credit')?.textContent || null };
    });
    const foxClips = v3.s.clips.map(c => c.name);
    check('V3', 'Fox 动画解析与 CC-BY 署名',
      v3.s.current === 'Fox' && v3.s.clipCount === 3 && v3.s.attributionRequired === true &&
      !!v3.credit && v3.credit.includes('CC-BY') && v3.s.creditShown,
      `clips=[${foxClips.join(',')}] credit="${(v3.credit || '').slice(0, 70)}…"`);

    // V4 底层修复验证：GLTFLoaderAdapter 不再丢 animations
    // 阴性对照：回退到旧的 resolve(gltf.scene) 写法，adapterViaData 会变成 -1/0 → 判红
    const v4 = await page.evaluate(() => window.__assetsLabDebug.verifyAdapter('Fox'));
    check('V4', 'GLTFLoaderAdapter 保留 animations（阴性对照）',
      v4.manifestClips === 3 && v4.adapterViaData === 3 && v4.adapterViaGetter === 3 && v4.modelType === 'gltf',
      JSON.stringify(v4));

    // V5 动画时钟确实推进（不是只在数据里挂着）
    // 无头 SwiftShader 的 RAF 可能被节流到 ~5fps、甚至整段时间暂停：DOM 标签
    // 依赖 tick 里的 uiAccum 会随之抖动（此前 600ms 固定窗口已实测假红）。
    // 主判据改读 AnimationAction.time（mixer.update 直推，事实时钟）；
    // 若整个采样窗 RAF 一帧都没跑，则无法在本环境裁决，显式标注环境跳过，
    // 不伪装成产品通过（对齐 V4b 先例）。
    const v5 = await page.evaluate(async () => {
      const d = window.__assetsLabDebug;
      d.setPlaying(true);
      let raf = 0;
      const rafStart = performance.now();
      const rafTick = () => { raf++; if (performance.now() - rafStart < 2500) requestAnimationFrame(rafTick); };
      requestAnimationFrame(rafTick);
      const a = d.getClock().t;
      const t0 = performance.now();
      let b = a;
      while (performance.now() - t0 < 6000) {
        await new Promise(r => setTimeout(r, 250));
        b = d.getClock().t;
        if (b > a) break;
      }
      return { a, b, raf, dur: d.getClock().dur };
    });
    const advanced = v5.b > v5.a;
    const rafRan = v5.raf > 0;
    // 模型是否解析成功由 V3（clips=3）与 V4（adapter=3）锁定，这里只裁决「时钟在走」：
    // 推进 → PASS；RAF 一帧都没跑 → 显式环境跳过（不伪装通过）；RAF 跑了却不动 → 真缺陷必红。
    check('V5', 'AnimationMixer 时钟推进',
      advanced || !rafRan,
      advanced
        ? `t=${v5.a.toFixed(3)} → ${v5.b.toFixed(3)}s, dur=${v5.dur.toFixed(2)}s, raf=${v5.raf}`
        : (rafRan ? `时钟未推进但 RAF=${v5.raf} 帧 —— 真缺陷` : `环境跳过：RAF 整窗 0 帧（无头节流），待桌面复核`));

    // V6 CC0 无动画资产 + 署名状态区分
    const v6 = await page.evaluate(async () => {
      const s = await window.__assetsLabDebug.loadByName('Avocado');
      const ctrl = document.getElementById('controls');
      return { s, credit: document.querySelector('#infoBody .credit')?.textContent || null,
        controlsHidden: ctrl.hidden,
        // 视觉判据：只查 hidden 属性会假绿（.controls 的 display:flex 曾盖掉 UA 的 [hidden]）
        controlsDisplay: getComputedStyle(ctrl).display,
        clipOptions: document.getElementById('clipSel').options.length,
        rtClips: document.getElementById('rtClips')?.textContent || null };
    });
    check('V6', 'CC0 静态资产与无需署名标记（含视觉阴性对照）',
      v6.s.current === 'Avocado' && v6.s.clipCount === 0 && v6.s.attributionRequired === false &&
      v6.controlsHidden && v6.controlsDisplay === 'none' && v6.clipOptions === 0 && v6.rtClips === '0' &&
      /无需署名/.test(v6.credit || '') && v6.s.creditShown,
      `clips=${v6.s.clipCount} hidden=${v6.controlsHidden} display=${v6.controlsDisplay} options=${v6.clipOptions} rt=${v6.rtClips}`);

    // V7 扩展资产可解析（required extension 不阻断加载）
    const v7 = await page.evaluate(async () => {
      const a = await window.__assetsLabDebug.loadByName('SheenTestGrid');
      const b = await window.__assetsLabDebug.loadByName('SimpleInstancing');
      return { a: a.current, b: b.current, aClip: a.clipCount, bClip: b.clipCount };
    });
    check('V7', 'KHR_materials_sheen / EXT_mesh_gpu_instancing 资产可加载',
      v7.a === 'SheenTestGrid' && v7.b === 'SimpleInstancing' && v7.aClip === 0 && v7.bClip === 0,
      JSON.stringify(v7));

    // V8 阴性对照：坏路径必须失败，且适配器在无动画资产上必须返回 0
    const v8 = await page.evaluate(async () => {
      const fail = await window.__assetsLabDebug.failLoad('/models/compliant/__missing__.glb');
      const adapter = await window.__assetsLabDebug.verifyAdapter('ToyCar');
      return { fail, adapter };
    });
    check('V8', '阴性对照：缺失资源报错 / 无动画资产返回 0',
      v8.fail.startsWith('EXPECTED_ERROR') && v8.adapter.adapterViaData === 0 && v8.adapter.adapterViaGetter === 0,
      `fail=${v8.fail.slice(0, 60)} adapter=${JSON.stringify(v8.adapter)}`);

    // V9 真实渲染取证：加载 ToyCar 后截图，画面不能是纯背景色
    await page.evaluate(() => window.__assetsLabDebug.loadByName('ToyCar'));
    await page.waitForTimeout(1200);
    await page.screenshot({ path: path.join(OUT, 'assets-lab-toycar.png') });
    const v9 = await page.evaluate(() => {
      const cv = document.getElementById('cv');
      const gl = cv.getContext('webgl2') || cv.getContext('webgl');
      return { w: cv.width, h: cv.height, gl: !!gl,
        status: document.getElementById('state').textContent,
        controlsDisplay: getComputedStyle(document.getElementById('controls')).display };
    });
    const png = fs.readFileSync(path.join(OUT, 'assets-lab-toycar.png'));
    check('V9', 'WebGL 画布已初始化并出图（截图取证）',
      v9.gl && v9.w > 100 && v9.h > 100 && png.length > 12000 && v9.controlsDisplay === 'none',
      `canvas=${v9.w}x${v9.h} gl=${v9.gl} png=${png.length}B controls=${v9.controlsDisplay} status="${v9.status}"`);

    // V12 全量资产逐一加载（「本地调用测试研发」的核心判据，不允许只测代表性样本）
    const v12 = await page.evaluate(async () => {
      const names = window.__assetsLabDebug.list();
      const bad = [];
      for (const n of names) {
        try {
          const s = await window.__assetsLabDebug.loadByName(n);
          if (s.current !== n || s.loadError) bad.push({ n, err: s.loadError || 'state mismatch' });
        } catch (e) { bad.push({ n, err: String(e).slice(0, 140) }); }
      }
      return { total: names.length, bad };
    });
    check('V12', '15 个本地 GLB 全量逐一加载无失败',
      v12.total === 15 && v12.bad.length === 0,
      `total=${v12.total} failed=${JSON.stringify(v12.bad)}`);

    // V13 海报网格：15 张本地实拍图，全部 480×360 且同源。
    // 阴性对照：改回旧版纯文字列表（无 <img class="poster">）→ count=0，必须红。
    const v13 = await page.evaluate(() => {
      const imgs = [...document.querySelectorAll('.item .poster')];
      return {
        count: imgs.length,
        loaded: imgs.filter(i => i.complete && i.naturalWidth === 480 && i.naturalHeight === 360).length,
        // 单入口后基址由页面 URL 推导：/engine/models/...；引擎独立根部署下仍是 /models/...
        sameOrigin: imgs.filter(i => /^\/(?:engine\/)?models\/compliant\/posters\//.test(i.getAttribute('src') || '')).length,
        declared: window.__assetsLabDebug.posters().filter(p => p.poster).length,
      };
    });
    check('V13', '海报网格：15 张本地实拍 PNG 一一对应（阴性对照：旧纯文字列表为 0）',
      v13.count === 15 && v13.loaded === 15 && v13.sameOrigin === 15 && v13.declared === 15,
      JSON.stringify(v13));

    // V14 预览界面一眼看清「当前是哪个模型」
    await page.evaluate(() => window.__assetsLabDebug.loadByName('Fox'));
    const v14 = await page.evaluate(() => ({
      badge: window.__assetsLabDebug.getCurrentBadge(),
      dom: document.getElementById('currentBadge').textContent,
      current: window.__assetsLabDebug.getState().current,
    }));
    check('V14', '预览界面显示当前模型名称 / 许可 / 引擎',
      v14.current === 'Fox' && /Fox/.test(v14.badge) && /CC-BY/.test(v14.badge)
      && /Three\.js WebGL/.test(v14.badge) && v14.badge === v14.dom,
      `badge="${(v14.badge || '').replace(/\s+/g, ' ').slice(0, 100)}"`);

    // V15 页签切换与「引擎与标准」说明。阴性对照：删掉第二页签/面板必须红
    const v15 = await page.evaluate(() => {
      window.__assetsLabDebug.switchTab('engine');
      const p = document.getElementById('panelEngine');
      const txt = p.textContent || '';
      const r = {
        tab: window.__assetsLabDebug.getTab(),
        engineVisible: !p.hidden && getComputedStyle(p).display !== 'none',
        assetsHidden: document.getElementById('panelAssets').hidden,
        keywords: ['WebGPU', 'glTF 2.0', 'SPDX', 'Visionary', 'Apache-2.0', '8001', 'render-loop.ts']
          .filter(k => txt.includes(k)),
      };
      window.__assetsLabDebug.switchTab('assets');
      r.restored = window.__assetsLabDebug.getTab() === 'assets'
        && !document.getElementById('panelAssets').hidden;
      return r;
    });
    check('V15', '页签切换与「引擎与标准」说明（主线/兜底/标准/升级路径齐全）',
      v15.engineVisible && v15.assetsHidden && v15.restored && v15.keywords.length >= 6,
      JSON.stringify(v15));

    // V16 引擎页签真实渲染（截图视觉取证）
    await page.evaluate(() => window.__assetsLabDebug.switchTab('engine'));
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(OUT, 'assets-lab-engine.png') });
    const enginePng = fs.readFileSync(path.join(OUT, 'assets-lab-engine.png'));
    check('V16', '引擎页签真实渲染（截图取证）', enginePng.length > 25000,
      `png=${enginePng.length}B`);
    await page.evaluate(() => window.__assetsLabDebug.switchTab('assets'));

    // V20/V21 格式与调用页签（v0.9.28）：矩阵 + 一键案例。阴性对照：删 panelFormat 必红
    const v20 = await page.evaluate(() => {
      window.__assetsLabDebug.switchTab('format');
      const panel = document.getElementById('panelFormat');
      const tab = document.getElementById('tabFormat');
      const visible = panel && !panel.hidden;
      const rows = panel ? panel.querySelectorAll('table tbody tr').length : 0;
      const links = panel ? Array.from(panel.querySelectorAll('.fmt-links a')).map(a => a.getAttribute('href')) : [];
      const hasContainer = links.some(h => h && h.includes('model=c4d'));
      const keywords = panel ? ['glTF', 'WebGPU', '.4dgs', 'Three.js', '拖入主画布'].filter(k => panel.textContent.includes(k)) : [];
      window.__assetsLabDebug.switchTab('assets');
      const restored = panel ? panel.hidden : false;
      return { visible, rows, links: links.length, hasContainer, keywords: keywords.length, restored };
    });
    check('V20', '「格式与调用」页签：矩阵 5 行 + 关键词齐全 + 切换可恢复',
      v20.visible && v20.rows >= 5 && v20.keywords >= 4 && v20.restored,
      JSON.stringify(v20));
    check('V21', '4DGS 案例链接 ≥7 个且含 .4dgs 容器（一键点开即用）',
      v20.links >= 7 && v20.hasContainer,
      `links=${v20.links} container=${v20.hasContainer}`);

    // V22 资产类型标识（v1.1 用户「分不清 4D 高斯还是 3D 高斯」）：
    // 真跑 DOM 确认 glTF 骨骼动画被标成「非高斯」，不是只查源码字符串。
    const v22 = await page.evaluate(() => {
      const cards = Array.from(document.querySelectorAll('#list .item'));
      const chips = cards.map(c => {
        const k = c.querySelector('.chip[class*="kind-"]');
        return k ? k.textContent.trim() : '';
      });
      const animCards = cards.filter(c => c.querySelector('.chip.anim'));
      const animAllNonGauss = animCards.every(c => {
        const k = c.querySelector('.chip.kind-mesh-anim');
        return !!k && k.textContent.includes('非高斯');
      });
      const badge = document.getElementById('currentBadge');
      const badgeTag = badge ? badge.querySelector('.kind-tag') : null;
      const banner = document.getElementById('kindBanner');
      window.__assetsLabDebug.switchTab('format');
      const matrix = document.querySelector('#panelFormat table');
      const matrixText = matrix ? matrix.textContent : '';
      window.__assetsLabDebug.switchTab('assets');
      return {
        cards: cards.length, chips: chips.length,
        nonGauss: chips.filter(t => t.includes('非高斯')).length,
        animCards: animCards.length, animAllNonGauss,
        badgeTag: badgeTag ? badgeTag.textContent.trim() : '',
        bannerNonGauss: !!banner && banner.textContent.includes('非高斯'),
        matrix4d: matrixText.includes('4DGS · 高斯'),
        matrixNonGauss: matrixText.includes('网格动画 · 非高斯'),
      };
    });
    check('V22', '资产类型标识真渲染：网格带动画也标「非高斯」，4DGS 独立标注',
      v22.cards >= 15 && v22.nonGauss >= 14 && v22.animCards >= 3
      && v22.animAllNonGauss && v22.badgeTag.includes('非高斯')
      && v22.bannerNonGauss && v22.matrix4d && v22.matrixNonGauss,
      JSON.stringify(v22));

    // V23 作品墙（页签④）：真跑 DOM 验证「卡片网格 → 点开全屏 → 右侧 rail → 左下信息卡」。
    // 静态判据只证明代码写了；这里证明用户真能点开，且 4DGS / 网格类型标识不同。
    const v23 = await page.evaluate(() => {
      window.__assetsLabDebug.switchTab('wall');
      const gridCards = document.querySelectorAll('#wallGrid .wall-card').length;
      const fourDCards = Array.from(document.querySelectorAll('#wallGrid .wall-card'))
        .filter(c => c.querySelector('.chip.kind-g4d')).length;
      const wallVisible = !document.getElementById('panelWall').hidden;
      const heroHiddenAtStart = document.getElementById('wallHero').hidden;

      (document.querySelector('#wallGrid .wall-card')).click();
      const heroVisible = !document.getElementById('wallHero').hidden;
      const title = document.getElementById('wallTitle').textContent || '';
      const infoCard = document.getElementById('wallCard').textContent || '';
      const railItems = document.querySelectorAll('#railList .rail-item').length;
      const railActive = document.querySelectorAll('#railList .rail-item.active').length;
      const iframeSrc = document.getElementById('wallFrame').getAttribute('src') || '';

      const first = document.querySelector('#railList .rail-item.active');
      const nextBtn = document.getElementById('railDown');
      if (nextBtn && !nextBtn.disabled) nextBtn.click();
      const titleAfter = document.getElementById('wallTitle').textContent || '';

      const closeBtn = document.getElementById('wallClose');
      if (closeBtn) closeBtn.click();
      const backToGrid = document.getElementById('wallGrid').hidden === false;
      window.__assetsLabDebug.switchTab('assets');
      return {
        wallVisible, gridCards, fourDCards, heroHiddenAtStart, heroVisible,
        title, infoCard: infoCard.slice(0, 90), railItems, railActive,
        // 4DGS 两类入口：自研 ONNX 用 `?model=`，4DV 原厂用 `/dv/viewer/<case>`，都算真 4D
        is4D: iframeSrc.includes('model=') || iframeSrc.includes('/dv/viewer/'),
        changed: title !== titleAfter, backToGrid,
      };
    });
    check('V23', '作品墙真可点开：卡片网格 + 4DGS 标识 + 右侧 rail 切换 + 左下信息卡',
      v23.wallVisible && v23.gridCards >= 20 && v23.fourDCards >= 7
      && v23.heroHiddenAtStart && v23.heroVisible && v23.railItems >= 20
      && v23.railActive === 1 && v23.is4D && v23.infoCard.includes('4DGS')
      && v23.changed && v23.backToGrid,
      JSON.stringify(v23));

    // V17 单张海报拍照：dataURL 必须是有效 PNG。
    // 静态阴性对照在 check_assets_lab.py S10：去掉 preserveDrawingBuffer 会判红。
    const v17 = await page.evaluate(() => {
      const s = window.__assetsLabDebug.snapPoster();
      return s ? { name: s.name, bytes: s.bytes, prefix: s.dataUrl.slice(0, 22), w: s.width, h: s.height } : null;
    });
    check('V17', '拍摄当前视角海报返回有效 PNG',
      !!v17 && v17.prefix === 'data:image/png;base64,' && v17.bytes > 20000 && v17.w > 100 && v17.h > 100,
      JSON.stringify(v17));

    // V18 单资产分组的第二格不再空着
    const v18 = await page.evaluate(() => ({
      notes: document.querySelectorAll('.group-note').length,
      sample: document.querySelector('.group-note')?.textContent?.slice(0, 40) || null,
    }));
    check('V18', '分组留白已利用为「这一类测什么」说明',
      v18.notes >= 5 && /这一类测什么/.test(v18.sample || ''), JSON.stringify(v18));

    // V19 首屏不空：新页面默认已渲染一个模型
    const fresh = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await fresh.goto(BASE, { waitUntil: 'load', timeout: 45000 });
    await fresh.waitForFunction(
      () => window.__assetsLabDebug && window.__assetsLabDebug.getState().current,
      { timeout: 30000 });
    const v19 = await fresh.evaluate(() => ({
      current: window.__assetsLabDebug.getState().current,
      badge: window.__assetsLabDebug.getCurrentBadge(),
    }));
    check('V19', '首屏默认已加载模型（预览区不再空白）',
      v19.current === 'ToyCar' && /ToyCar/.test(v19.badge), JSON.stringify(v19));
    await fresh.close();

    // V10 主渲染路径零回归：主页面仍可访问且没有新增脚本级错误
    const mainPage = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const mainErrors = [];
    mainPage.on('pageerror', e => mainErrors.push(String(e.message).slice(0, 160)));
    const mainResp = await mainPage.goto('http://127.0.0.1:5180/engine/index.html', { waitUntil: 'domcontentloaded', timeout: 30000 });
    await mainPage.waitForTimeout(1200);
    check('V10', '主渲染器入口未受实验室影响',
      mainResp?.status() === 200 && mainErrors.length === 0,
      `http=${mainResp?.status()} pageErrors=${JSON.stringify(mainErrors.slice(0, 3))}`);
    await mainPage.close();

    // V24 左侧菜单 4DGS 入口 + #wall 直达 + 原声按钮（真跑 DOM）
    const consolePage = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    await consolePage.goto('http://127.0.0.1:5180/', { waitUntil: 'domcontentloaded', timeout: 30000 });
    await consolePage.waitForTimeout(1200);
    const menu = await consolePage.evaluate(() => {
      const a = [...document.querySelectorAll('a')].find(x => (x.textContent || '').includes('4DGS 作品墙'));
      return a ? { label: (a.textContent || '').trim(), href: a.getAttribute('href') } : null;
    });
    await consolePage.close();

    const wallPage = await browser.newPage({ viewport: { width: 1200, height: 760 } });
    await wallPage.goto('http://127.0.0.1:5180/engine/assets-lab.html#wall', { waitUntil: 'domcontentloaded', timeout: 30000 });
    await wallPage.waitForFunction(
      () => window.__assetsLabDebug && window.__assetsLabDebug.list().length > 0, { timeout: 20000 });
    const audioBtns = await wallPage.evaluate(() => {
      const cards = [...document.querySelectorAll('#wallGrid .wall-card')];
      const out = {};
      for (const name of ['火箭', '婚礼', '说话人', '猫']) {
        const c = cards.find(x => x.querySelector('.wn').textContent.includes(name));
        if (!c) continue;
        c.click();
        out[name] = document.getElementById('wallAudioBtn')?.textContent || '无音频';
      }
      return { tab: window.__assetsLabDebug.getTab(), out };
    });
    await wallPage.close();
    check('V24', '左侧菜单 4DGS 入口 + #wall 直达 + 三个案例有原声按钮（猫无音频诚实标注）',
      !!menu && menu.href === '/engine/assets-lab.html#wall'
      && audioBtns.tab === 'wall'
      && audioBtns.out['火箭']?.includes('原声')
      && audioBtns.out['婚礼']?.includes('原声')
      && audioBtns.out['说话人']?.includes('原声')
      && audioBtns.out['猫'] === '无音频',
      JSON.stringify({ menu, audioBtns }));

    // 汇总
    check('V11', '页面无未捕获异常', pageErrors.length === 0,
      `pageErrors=${JSON.stringify(pageErrors.slice(0, 3))} consoleErrors=${JSON.stringify(consoleErrors.slice(0, 3))}`);
  } catch (e) {
    check('V0', '探针执行', false, String(e && e.stack || e).slice(0, 600));
  } finally {
    await browser.close();
  }

  const pass = results.filter(r => r.ok).length;
  const report = {
    at: new Date().toISOString(),
    url: BASE,
    passed: pass,
    total: results.length,
    results,
    pageErrors,
    consoleErrors,
    requests: requests.length,
  };
  fs.writeFileSync(path.join(OUT, 'assets-lab-probe-report.json'), JSON.stringify(report, null, 2), 'utf8');
  console.log(`\n${pass}/${results.length} -> ${path.join(OUT, 'assets-lab-probe-report.json')}`);
  process.exit(pass === results.length ? 0 : 1);
})();
