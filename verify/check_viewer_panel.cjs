/* 4dgs-viewer 右侧面板整理验收（纯布局改动，零逻辑改动）。
 *
 * 判据：
 *  1. 所有 JS 依赖的 id / class 仍存在（折叠区里的元素也必须能查到，DOM 不删除）。
 *  2. 两个抽屉默认收起；展开后里面的按钮仍可见可点（不破坏既有交互）。
 *  3. 面板在 1440×900 下不触 CSS max-height: calc(100% - 80px) = 820。
 *     注意：旧版用 scrollHeight > clientHeight 判溢出是假绿 —— .side-panel
 *     只有 max-height、没有固定 height，元素高度自适应内容，两者恒相等。
 *  4. 「资产与数据源」在首屏可见（改前被埋在滚动区底部）。
 *  5. 阴性对照：把两个抽屉展开 = 还原旧的「全部平铺」，高度必须显著回升，
 *     否则「折叠生效」这个结论锁不住。
 *  6. 新增 GLB 资产实验室入口（链接 + 拖拽提示）确实在主界面。
 *
 * 前置：:3001 已由 start-4dgs.bat --web4d 启动（Vite dev）。
 * 运行：NODE_PATH=/d/HBuilderProjects/web3D/node_modules node verify/check_viewer_panel.cjs
 */
const { chromium } = require('playwright');
const fs = require('fs');

const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:5180/engine';
const URL = `${BASE}/?model=real`;
const DIR = 'D:/HBuilderProjects/web4D/verify/out/audit';
fs.mkdirSync(DIR, { recursive: true });

const IDS = [
  'sidePanel', 'timeSlider', 'timeValue', 'playBtn', 'speedSelect', 'statusLine',
  'assetSelect', 'fixSelect', 'assetName', 'assetCount', 'assetSource',
  'resetViewBtn', 'orbitBtn', 'resetRotBtn', 'rotLine',
  'dropZone', 'browseButton', 'fileInput', 'recentFiles', 'recentFilesList',
  'togglePanel',
];

(async () => {
  const browser = await chromium.launch({ headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e.message).slice(0, 180)));
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(2000);

  const collapsed = await page.evaluate((ids) => {
    const s = document.querySelector('.side-panel');
    const missing = ids.filter((id) => !document.getElementById(id));
    const drawers = [...document.querySelectorAll('details.drawer')];
    const first = document.querySelector('.panel-section');
    const asset = document.getElementById('assetSelect');
    const rect = s.getBoundingClientRect();
    // .side-panel 是 max-height 自适应、没有固定 height，
    // 因此 scrollHeight > clientHeight 恒为 false —— 这是假绿判据。
    // 真实的溢出判据：面板实际高度 vs CSS 的 max-height: calc(100% - 80px)。
    const maxHeight = window.innerHeight - 80;
    return {
      scrollHeight: s.scrollHeight, clientHeight: s.clientHeight,
      panelHeight: Math.round(rect.height), maxHeight,
      overflows: Math.round(rect.height) >= maxHeight,
      // 单入口下响应层把 href 补成 /engine/assets-lab.html，不能再用精确等号匹配
      labLink: document.querySelector('a[href*="assets-lab.html"]')?.getAttribute('href') || null,
      labLinkText: document.querySelector('a[href*="assets-lab.html"]')?.textContent?.trim() || null,
      dropHint: (document.getElementById('dropZone')?.textContent || '').includes('本地合规资产实验室'),
      missing,
      drawer_count: drawers.length,
      drawers_open: drawers.map((d) => d.open),
      rot_presets: document.querySelectorAll('.rot-preset').length,
      rot_btns: document.querySelectorAll('.rot-btn').length,
      first_section_title: first?.querySelector('h3')?.textContent?.trim(),
      asset_visible_in_first_screen: asset
        ? asset.getBoundingClientRect().bottom <= rect.bottom : false,
      asset_value: asset?.value,
      source_note: document.querySelector('.source-note')?.innerText?.replace(/\s+/g, ' ').trim() || '',
      sections: [...document.querySelectorAll('.panel-section')].map((x) => ({
        t: (x.querySelector('h3') || x.querySelector('summary'))?.textContent?.replace(/\s+/g, ' ').trim(),
        h: Math.round(x.getBoundingClientRect().height),
      })),
    };
  }, IDS);

  // 无头环境没有 WebGPU，页面会盖一层 rgba(8,9,13,.9) 的提示遮罩，
  // 元素截图会把它一起截进去导致面板发暗。仅在探针里隐藏它，不改产品代码。
  await page.evaluate(() => {
    const n = document.getElementById('noWebGPU');
    if (n) n.style.display = 'none';
  });
  await page.locator('.side-panel').screenshot({ path: `${DIR}/viewer-panel-after.png` });

  // 阴性对照：全部展开 = 旧平铺行为，高度必须显著回升
  await page.evaluate(() => document.querySelectorAll('details.drawer').forEach((d) => { d.open = true; }));
  await page.waitForTimeout(250);
  const expanded = await page.evaluate(() => {
    const s = document.querySelector('.side-panel');
    return {
      scrollHeight: s.scrollHeight, clientHeight: s.clientHeight,
      rot_visible: [...document.querySelectorAll('.rot-btn')].every(
        (b) => b.getBoundingClientRect().height > 0),
      drop_visible: document.getElementById('dropZone').getBoundingClientRect().height > 0,
    };
  });
  await page.locator('.side-panel').screenshot({ path: `${DIR}/viewer-panel-after-expanded.png` });
  await browser.close();

  const verdicts = {
    'JS 依赖的所有 id 仍在（含折叠区内）': {
      pass: collapsed.missing.length === 0, missing: collapsed.missing,
      negative_control: '把任一按钮移出 DOM / 改 id，对应功能立刻失效 → 必须红',
    },
    '两个抽屉默认收起，10 个旋转按钮仍在 DOM': {
      pass: collapsed.drawer_count === 2 && collapsed.drawers_open.every((o) => o === false)
        && collapsed.rot_presets === 4 && collapsed.rot_btns === 6,
      drawers: collapsed.drawers_open, presets: collapsed.rot_presets, rot_btns: collapsed.rot_btns,
      note: '2 行预设(4) + 3 行轴向微雕(6) = 10 个，与改前完全一致',
      negative_control: '删掉 details 或删按钮，数量不符 → 必须红',
    },
    '面板高度低于 CSS max-height 上限（改前 1112 / 820）': {
      // 旧判据 scrollHeight > clientHeight 恒为 false（元素无固定 height）→ 假绿，已修正
      pass: collapsed.overflows === false && collapsed.panelHeight < collapsed.maxHeight - 20,
      panelHeight: collapsed.panelHeight, maxHeight: collapsed.maxHeight,
      scrollHeight: collapsed.scrollHeight, clientHeight: collapsed.clientHeight,
      negative_control: '展开全部抽屉后高度必须超过 maxHeight 或显著回升 → 见下条；'
        + '若把 .side-panel 改成固定 height 并删掉抽屉，此判据会失真，必须同时复核 panelHeight',
    },
    '资产与数据源前移到首屏可见': {
      pass: collapsed.asset_visible_in_first_screen === true,
      visible: collapsed.asset_visible_in_first_screen, asset_value: collapsed.asset_value,
      sections: collapsed.sections,
      negative_control: '把资产信息放回末尾，assetSelect 落在可视区外 → 必须红',
    },
    '静态数据源说明在位（澄清降级采样 vs 全量）': {
      pass: /非贴图/.test(collapsed.source_note)
        && /12 万点降级采样/.test(collapsed.source_note)
        && /40 万点去降级全量/.test(collapsed.source_note),
      text: collapsed.source_note,
      negative_control: '删掉说明条，用户仍无法判断当前是不是完整资产 → 必须红',
    },
    '阴性对照：展开全部 = 旧平铺，高度显著回升且按钮可见': {
      pass: expanded.scrollHeight > collapsed.scrollHeight + 250
        && expanded.rot_visible && expanded.drop_visible,
      collapsed_h: collapsed.scrollHeight, expanded_h: expanded.scrollHeight,
      delta: expanded.scrollHeight - collapsed.scrollHeight,
      rot_visible: expanded.rot_visible, drop_visible: expanded.drop_visible,
      negative_control: '若展开后高度不变，说明折叠根本没生效 → 必须红',
    },
    'GLB 资产实验室入口已接线（链接 + 拖拽提示）': {
      // 单入口下 HTML 响应层把根路径补成 /engine/assets-lab.html；
      // 引擎独立运行时仍是 /assets-lab.html，两种都算接线正确。
      pass: /^\/(?:engine\/)?assets-lab\.html$/.test(collapsed.labLink || '')
        && /15 个 GLB/.test(collapsed.labLinkText || '') && collapsed.dropHint === true,
      labLink: collapsed.labLink, labLinkText: collapsed.labLinkText, dropHint: collapsed.dropHint,
      negative_control: '删掉 <a> 或改 href，用户无法从主界面找到 GLB 测试页 → 必须红',
    },
    '无未捕获脚本异常': {
      pass: pageErrors.length === 0, pageErrors,
      negative_control: '改坏 DOM 导致 JS 找不到元素会抛异常 → 必须红',
    },
  };

  const payload = { url: URL, verdicts, collapsed, expanded,
    screenshots: [`${DIR}/viewer-panel-after.png`, `${DIR}/viewer-panel-after-expanded.png`] };
  fs.writeFileSync(`${DIR}/viewer-panel-report.json`, JSON.stringify(payload, null, 2));
  console.log(JSON.stringify({
    verdicts: Object.fromEntries(Object.entries(verdicts).map(([k, v]) => [k, v.pass])),
    highlights: { before_h: 1112, after_h: collapsed.scrollHeight,
      expanded_h: expanded.scrollHeight, client_h: collapsed.clientHeight,
      sections: collapsed.sections, asset_value: collapsed.asset_value },
  }, null, 2));
  const fails = Object.entries(verdicts).filter(([, v]) => !v.pass).map(([k]) => k);
  console.log(fails.length ? 'FAIL: ' + fails.join(' | ')
    : `ALL PASS (${Object.keys(verdicts).length}/${Object.keys(verdicts).length})`);
  process.exit(fails.length ? 1 : 0);
})().catch((e) => { console.error('PROBE_FAIL', e); process.exit(1); });
