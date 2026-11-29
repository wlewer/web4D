/* P1-5 运行时判据：断一帧素材时必须有可见降级提示，且主画布不静默黑屏。
 * 阴性对照：不拦截任何请求的正常页面不应出现该提示（排除误报）。
 * 不改用户数据；两个 context 用完即关，天然还原。
 * 运行：NODE_PATH=/d/HBuilderProjects/web3D/node_modules node verify/probe_p1_broken_frame.cjs
 */
const { chromium } = require('playwright');
const fs = require('fs');

const BASE = process.env.PROBE_BASE || 'http://127.0.0.1:5180';
const PID = process.env.PROBE_PROJECT || '82e0fdfb-4ad2-4566-9eea-abc8bc9f9a28';
const AID = process.env.PROBE_ASSET || '8ef88d3b-eb41-4002-bfe4-8fa1216548c6';
const DIR = 'D:/HBuilderProjects/web4D/verify/out/audit';
const URL = `${BASE}/player?project=${PID}&asset=${AID}`;
fs.mkdirSync(DIR, { recursive: true });

async function runCase(browser, tag, broken) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const pageErrors = [];
  let aborted = 0;
  page.on('pageerror', (e) => pageErrors.push(String(e.message).slice(0, 160)));
  if (broken) {
    // 只断一张：t=1 的 cam_00，属于首屏预热范围，必然被请求
    await page.route('**/frames/v000_t001.jpg', (route) => {
      aborted++;
      return route.abort();
    });
  }
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(2500);
  const btn = page.getByRole('button', { name: '加载生成素材' });
  if (!(await btn.isDisabled())) await btn.click();
  await page.waitForTimeout(6000);

  const observed = await page.evaluate(() => {
    const text = document.body.innerText;
    const match = text.match(/素材帧加载失败[^\n]*/);
    return {
      error_visible: !!match,
      error_text: match ? match[0] : '',
      img_errors: window.__web4dStats?.imgErrors ?? 0,
      cached_frames: window.__web4dStats?.cachedFrames ?? 0,
      canvas_count: document.querySelectorAll('canvas').length,
    };
  });
  const shot = `${DIR}/p1-broken-${tag}.png`;
  await page.screenshot({ path: shot });
  await ctx.close();
  return { tag, broken, aborted, ...observed, pageErrors, screenshot: shot };
}

(async () => {
  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  let broken, healthy;
  try {
    broken = await runCase(browser, 'broken', true);
    healthy = await runCase(browser, 'healthy', false);
  } finally {
    await browser.close();
  }
  const payload = {
    verdicts: {
      '断帧可见降级': {
        pass: broken.aborted > 0 && broken.error_visible && broken.img_errors >= 1,
        note: '拦截一张帧后应出现红字提示且 imgErrors 计数增加',
      },
      '阴性对照（正常页面不误报）': {
        pass: !healthy.error_visible && healthy.img_errors === 0,
      },
      '无未捕获异常': {
        pass: broken.pageErrors.length === 0 && healthy.pageErrors.length === 0,
      },
    },
    cases: { broken, healthy },
  };
  fs.writeFileSync(`${DIR}/p1-broken-report.json`, JSON.stringify(payload, null, 2));
  console.log(JSON.stringify(payload, null, 2));
})();
