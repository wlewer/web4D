/**
 * 批量核实作品的详情页是否真有「Stream in 2D + Play」可交互入口。
 * API 的 is2DViewerEnabled/isDynamic 会假绿（Raw Meets Raw 三项全 True 却只有视频预览），
 * 必须以页面实际渲染的按钮为准 —— 这是「作品墙能控制」的硬判据。
 *
 * 用法：NODE_PATH=... node verify/probe_streamable_buttons.cjs <id1> <id2> ...
 */
const { chromium } = require('playwright');

const IDS = process.argv.slice(2);
(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  });
  const page = await ctx.newPage();
  for (const id of IDS) {
    try {
      await page.goto(`https://gracia.ai/store/creator/content/${id}`, { waitUntil: 'networkidle', timeout: 90000 });
      await page.waitForTimeout(5000);
      const r = await page.evaluate(() => {
        const txts = [...document.querySelectorAll('button,a')].map((b) => (b.innerText || '').trim());
        return {
          stream2d: txts.some((t) => /stream in 2d/i.test(t)),
          play: txts.some((t) => /^play$/i.test(t)),
          streamable: (document.body.innerText || '').includes('Streamable'),
          vrOnly: /install app to run in vr/i.test(document.body.innerText || ''),
          title: (document.querySelector('h1')?.innerText || '').slice(0, 60),
        };
      });
      const ok = r.stream2d && r.play;
      console.log(`${ok ? 'PASS' : 'FAIL'} ${id.slice(0, 8)} stream2d=${r.stream2d} play=${r.play} streamableTag=${r.streamable} vrOnly=${r.vrOnly} title=${r.title}`);
    } catch (e) {
      console.log(`ERR  ${id.slice(0, 8)} ${String(e).slice(0, 100)}`);
    }
  }
  await browser.close();
})();
