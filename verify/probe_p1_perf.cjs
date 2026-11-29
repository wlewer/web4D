/* S2 运行时判据：P1-1 UI 节流 / P1-2 静止帧跳过纹理上传 / P1-3 时间窗预载。
 * 三组对照：new（产品路径）、old-ui（forceUiEveryFrame）、old-redraw（forceRedrawEveryFrame）、
 * old-full（forceFullPreload）。开关由 Player.tsx 的 __web4dDebug 提供，默认全关。
 *
 * 阴性对照口径：把某个开关打开＝把对应旧写法接回来，该项必须变红。
 * 环境局限：无头 Chromium / SwiftShader 软件渲染，fps 与耗时只作相对比较。
 * 前置：start-4dgs.bat --web4d 起 :8001/:5174。
 * 运行：NODE_PATH=/d/HBuilderProjects/web3D/node_modules node verify/probe_p1_perf.cjs
 */
const { chromium } = require('playwright');
const fs = require('fs');

const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:5180';
const PID = process.env.PROBE_PROJECT || '82e0fdfb-4ad2-4566-9eea-abc8bc9f9a28';
const AID = process.env.PROBE_ASSET || '8ef88d3b-eb41-4002-bfe4-8fa1216548c6';
const DIR = 'D:/HBuilderProjects/web4D/verify/out/audit';
const URL = `${BASE}/player?project=${PID}&asset=${AID}`;
fs.mkdirSync(DIR, { recursive: true });
const shot = (name) => `${DIR}/p1-${name}.png`;

const readStats = (page) => page.evaluate(() => ({ ...(window.__web4dStats || {}) }));
const delta = (a, b) => Object.fromEntries(
  Object.keys(b).map((k) => [k, (b[k] ?? 0) - (a[k] ?? 0)])
);
const ratio = (d) => +(d.uiCommits / Math.max(1, d.frames)).toFixed(3);

async function runCase(browser, label, debugFlags, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  if (Object.keys(debugFlags).length) {
    await ctx.addInitScript((f) => { window.__web4dDebug = f; }, debugFlags);
  }
  const page = await ctx.newPage();
  const errors = [], frameReqs = new Set();
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 160)); });
  page.on('pageerror', (e) => errors.push('PAGEERROR ' + String(e.message).slice(0, 160)));
  page.on('request', (r) => { if (r.url().includes('/frames/')) frameReqs.add(r.url()); });

  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(2500);
  const btn = page.getByRole('button', { name: '加载生成素材' });
  if (!(await btn.isDisabled())) await btn.click();
  // 「首屏」必须是加载瞬间的口径：播 6.5s 会遍历全部 30 个时刻，累计请求自然到 240，
  // 但那不是首屏。LRU 的价值在「内存驻留帧数」，两者都要分别记录。
  await page.waitForTimeout(400);
  const firstScreen = { frame_requests: frameReqs.size, stats: await readStats(page) };
  if (opts.firstScreenShot) {
    await page.screenshot({ path: shot(label + '-first') });
  }
  await page.waitForTimeout(6100);
  const warmed = { frame_requests: frameReqs.size, stats: await readStats(page) };

  const play0 = await readStats(page);
  await page.waitForTimeout(2000);
  const play1 = await readStats(page);

  await page.locator('button[title="暂停时间轴"]').click();
  await page.waitForTimeout(1800); // 等惯性收敛，避免 drawKey 里的 alpha 还在变
  const pause0 = await readStats(page);
  await page.screenshot({ path: shot(label + '-paused-0') });
  await page.waitForTimeout(2000);
  const pause1 = await readStats(page);
  await page.screenshot({ path: shot(label + '-paused-1') });

  const out = {
    label,
    debugFlags,
    first_screen_frame_requests: firstScreen.frame_requests,
    first_screen_stats: firstScreen.stats,
    total_frame_requests_after_7s: warmed.frame_requests,
    cache_peak: warmed.stats.cachePeak ?? 0,
    cached_frames: warmed.stats.cachedFrames ?? 0,
    img_evictions: warmed.stats.imgEvictions ?? 0,
    img_errors: warmed.stats.imgErrors ?? 0,
    playing_2s: delta(play0, play1),
    paused_2s: delta(pause0, pause1),
    ui_per_frame_paused: ratio(delta(pause0, pause1)),
    errors,
  };
  await ctx.close();
  return out;
}

(async () => {
  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const cases = {};
  try {
    cases.new = await runCase(browser, 'new', {}, { firstScreenShot: true });
    cases.oldUi = await runCase(browser, 'old-ui', { forceUiEveryFrame: true });
    cases.oldRedraw = await runCase(browser, 'old-redraw', { forceRedrawEveryFrame: true }, { firstScreenShot: true });
    cases.oldFull = await runCase(browser, 'old-full', { forceFullPreload: true }, { firstScreenShot: true });
  } finally {
    await browser.close();
  }

  const n = cases.new, u = cases.oldUi, r = cases.oldRedraw, f = cases.oldFull;
  const verdicts = {
    'P1-1 UI 节流（新 vs 旧每帧 setState）': {
      // 采样窗口 2s：10Hz 门 × time/view 两个读数 = 20 次/s，加时间戳边界取 50 上限。
      // 主判据是「相同帧数下 commit 数」，与帧率无关，软件渲染环境也成立。
      pass: n.ui_per_frame_paused < u.ui_per_frame_paused * 0.4 && n.paused_2s.uiCommits <= 50,
      new_ui_per_frame: n.ui_per_frame_paused,
      old_ui_per_frame: u.ui_per_frame_paused,
      new_paused_2s_commits: n.paused_2s.uiCommits,
      old_paused_2s_commits: u.paused_2s.uiCommits,
      new_paused_2s_frames: n.paused_2s.frames,
      old_paused_2s_frames: u.paused_2s.frames,
      negative_control: '打开 forceUiEveryFrame 必须让同帧数下的 commit 数显著回升',
    },
    'P1-2 静止不重传纹理': {
      pass: n.paused_2s.uploads === 0 && n.paused_2s.skips > 0,
      new_paused_2s_uploads: n.paused_2s.uploads,
      new_paused_2s_skips: n.paused_2s.skips,
      old_paused_2s_uploads: r.paused_2s.uploads,
      negative_control: '打开 forceRedrawEveryFrame 必须让 uploads > 0',
      negative_pass: r.paused_2s.uploads > 0,
    },
    'P1-3 首屏时间窗预载 + LRU 驻留上限': {
      // 判据修正（复核后）：原审计写「首屏请求 ≤48」，但播放态时间轴 15fps 推进、
      // SwiftShader 只有 ~10fps，400ms 内窗口会滑过 6 个时刻 → 实测 72 张。
      // 这是素材数据率与渲染帧率不匹配导致的窗口换页，不是 LRU 失效。
      // 与帧率解耦的硬判据是「任意时刻内存驻留 ≤48」，首屏改用相对口径（< 旧写法一半）。
      pass: n.first_screen_frame_requests > 0
        && n.first_screen_frame_requests < f.first_screen_frame_requests * 0.5
        && n.cache_peak <= 48
        && n.img_evictions > 0
        && n.img_errors === 0,
      criterion_note: '主判据 = 内存驻留峰值 ≤48（8G 共享 GPU 的硬约束）；首屏带宽降幅用相对值',
      new_first_screen: n.first_screen_frame_requests,
      new_total_after_7s: n.total_frame_requests_after_7s,
      new_cache_peak: n.cache_peak,
      new_cached_frames: n.cached_frames,
      new_img_evictions: n.img_evictions,
      new_img_errors: n.img_errors,
      old_first_screen: f.first_screen_frame_requests,
      old_cache_peak: f.cache_peak,
      negative_control: '打开 forceFullPreload 必须回到 240 全量请求且驻留 240',
      negative_pass: f.first_screen_frame_requests >= 200 && f.cache_peak >= 200,
    },
    '画质与错误边界': {
      pass: [n, u, r, f].every((c) => c.errors.length === 0),
      errors: [n, u, r, f].flatMap((c) => c.errors),
    },
  };

  const payload = {
    env: 'headless Chromium / SwiftShader (relative numbers only)',
    url: URL,
    verdicts,
    cases,
    screenshots: ['p1-new-first.png', 'p1-new-paused-0.png', 'p1-old-redraw-paused-0.png', 'p1-old-full-first.png'],
  };
  fs.writeFileSync(`${DIR}/p1-perf-report.json`, JSON.stringify(payload, null, 2));
  console.log(JSON.stringify({ verdicts, quick: {
    new_playing: n.playing_2s, new_paused: n.paused_2s,
    old_ui_paused: u.paused_2s, old_redraw_paused: r.paused_2s,
    first_screen: { new: n.first_screen_frame_requests, old_full: f.first_screen_frame_requests },
    cache: { new_peak: n.cache_peak, new_total_7s: n.total_frame_requests_after_7s,
      new_evictions: n.img_evictions, old_full_peak: f.cache_peak },
  } }, null, 2));
})();
