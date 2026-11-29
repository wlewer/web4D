/**
 * 本地 GLB 海报拍摄器（离线 / 零新增端口 / 不启停服务）
 *
 * 为什么要"拍"而不是网上找图：
 *   1. 部署现场断网，海报必须是本地文件；
 *   2. Fab 缩略图受 ToS 1.8 约束，不可用；
 *   3. 海报由本机 Three.js 渲染器对每个 GLB 实拍，保证「海报 ↔ 模型」一一对应，
 *      网格列表里看到什么，点开预览就是什么（不是示意图）。
 *
 * 复用 :3001/assets-lab.html 已有的 GLTFLoader + fitCamera + WebGLRenderer，
 * 通过 __assetsLabDebug.loadByName 逐个加载；用 CSS 隐去侧栏/信息面板/提示层，
 * 把画布固定成 480×360，再对 canvas 元素截图。
 *
 * 用法：
 *   NODE_PATH=/d/HBuilderProjects/web3D/node_modules node tools/snap_asset_posters.cjs
 *
 * 产物：
 *   4dgs-viewer/public/models/compliant/posters/<Name>.png   （15 张）
 *   verify/out/audit/asset-posters-report.json                （拍摄台账）
 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const ROOT = 'D:/HBuilderProjects/web4D';
const BASE = 'http://127.0.0.1:5180/engine/assets-lab.html';
const OUT = path.join(ROOT, '4dgs-viewer/public/models/compliant/posters');
const REPORT = path.join(ROOT, 'verify/out/audit/asset-posters-report.json');
const W = 480;
const H = 360;

// 海报模式：只留画布。html/body/layout/main/stage 全部锁成同一尺寸，
// 保证 15 张海报像素尺寸一致、机位一致（fitCamera 对同一画布宽高比结果稳定）。
const POSTER_CSS = `
  header, aside, #info, #hint, #state { display: none !important; }
  html, body, .layout, main, #stage {
    width: ${W}px !important; height: ${H}px !important;
    min-width: ${W}px !important; min-height: ${H}px !important;
    max-width: ${W}px !important; max-height: ${H}px !important;
    margin: 0 !important; padding: 0 !important; overflow: hidden !important;
  }
  #cv { display: block !important; width: ${W}px !important; height: ${H}px !important; }
`;

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  fs.mkdirSync(path.dirname(REPORT), { recursive: true });
  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage({
    viewport: { width: W, height: H },
    deviceScaleFactor: 1,
  });
  const pageErrors = [];
  page.on('pageerror', e => pageErrors.push(String(e.message).slice(0, 200)));

  const rows = [];
  try {
    await page.goto(BASE, { waitUntil: 'load', timeout: 30000 });
    await page.waitForFunction(() => !!window.__assetsLabDebug, { timeout: 15000 });
    await page.waitForFunction(() => window.__assetsLabDebug.list().length > 0, { timeout: 15000 });

    await page.addStyleTag({ content: POSTER_CSS });
    // 等 ResizeObserver -> renderer.setSize 生效，否则第一张会截到旧尺寸
    await page.waitForFunction(([w, h]) => {
      const cv = document.getElementById('cv');
      return cv && cv.width === w && cv.height === h;
    }, [W, H], { timeout: 10000 });
    await page.waitForTimeout(300);

    const names = await page.evaluate(() => window.__assetsLabDebug.list());
    for (const name of names) {
      let snap;
      try {
        snap = await page.evaluate(n => window.__assetsLabDebug.loadByName(n), name);
      } catch (e) {
        rows.push({ name, ok: false, error: String(e.message).slice(0, 200) });
        console.log(`FAIL ${name} :: ${String(e.message).slice(0, 120)}`);
        continue;
      }
      // 动画资产停在静态画面，避免同一模型不同次拍摄漂移
      await page.evaluate(() => window.__assetsLabDebug.setPlaying(false));
      await page.waitForTimeout(220);
      const file = path.join(OUT, `${name}.png`);
      await page.locator('#cv').screenshot({ path: file, animations: 'disabled' });
      const bytes = fs.statSync(file).size;
      // 字节数只用来挡「写盘失败 / 0 字节」，绝不拿它判断画面好坏：
      // AnimatedMorphCube 是居中白立方体，纯色多、PNG 仅 2.6KB，用 3KB 卡会假红。
      // 真正「海报里有没有模型」交给 verify/check_asset_posters.py 做像素分析。
      const ok = !snap.loadError && bytes > 1024;
      rows.push({
        name,
        ok,
        file: `posters/${name}.png`,
        bytes,
        clips: snap.clipCount,
        renderer: snap.renderer,
        loadError: snap.loadError || null,
      });
      console.log(`${ok ? 'OK  ' : 'FAIL'} ${name.padEnd(30)} ${String(bytes).padStart(8)} B  clips=${snap.clipCount}`);
    }
  } finally {
    await browser.close();
  }

  const report = {
    generated_at: new Date().toISOString(),
    base: BASE,
    width: W,
    height: H,
    renderer: 'THREE.WebGLRenderer (assets-lab, :3001)',
    total: rows.length,
    ok: rows.filter(r => r.ok).length,
    pageErrors,
    rows,
  };
  fs.writeFileSync(REPORT, JSON.stringify(report, null, 2), 'utf-8');
  console.log(`\n[posters] ${report.ok}/${report.total} -> ${OUT}`);
  console.log(`[posters] report -> ${REPORT}`);
  if (report.ok !== report.total || pageErrors.length) process.exitCode = 1;
})();
