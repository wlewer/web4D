/**
 * 深度取证：Gracia iframe 的 <audio> 是游离对象（querySelector 恒 null），
 * 必须在 iframe 创建前 hook Audio 构造函数才能抓到真实对象。
 * 逐帧轮询 currentTime 峰值，避免单次快照跨过片尾误判「没播」。
 */
const { chromium } = require('C:/Users/boston/.workbuddy/binaries/node/workspace/node_modules/playwright');
const fs = require('fs');
const HOST = 'http://127.0.0.1:5180';
const OUT = 'D:/HBuilderProjects/web4D/verify/out/wall-gracia-audio';
fs.mkdirSync(OUT, { recursive: true });

(async () => {
  const browser = await chromium.launch({
    headless: false, channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist',
           '--autoplay-policy=no-user-gesture-required'],
  });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });

  // 在所有 frame 里注入 Audio 构造函数钩子（addInitScript 覆盖子 frame）
  await ctx.addInitScript(() => {
    const RealAudio = window.Audio;
    window.__audioObjects = [];
    window.Audio = function (...args) {
      const a = new RealAudio(...args);
      window.__audioObjects.push(a);
      return a;
    };
    window.Audio.prototype = RealAudio.prototype;
  });

  const page = await ctx.newPage();
  await page.goto(HOST + '/wall', { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForTimeout(4000);

  const names = ['Singer', 'Fashion'];
  const results = [];
  for (const name of names) {
    const btn = page.getByRole('button', { name: new RegExp('^' + name, 'i') }).first();
    if (!await btn.count()) { results.push({ name, error: 'button not found' }); continue; }
    await btn.click();
    await page.waitForTimeout(1500);

    // 用户手势触发播放（播放器要求 pointerdown）——直接点 iframe 内部
    const frames = page.frames().filter(f => f.url().includes('/gracia/'));
    let clickedInFrame = false;
    for (const f of frames) {
      try {
        const canvas = await f.locator('canvas').first();
        if (await canvas.count()) { await canvas.click({ position: { x: 300, y: 250 }, timeout: 5000 }); clickedInFrame = true; break; }
      } catch (e) { /* next frame */ }
    }
    if (!clickedInFrame) await page.mouse.click(700, 500);
    const samples = [];
    for (let i = 0; i < 12; i++) {
      await page.waitForTimeout(700);
      for (const f of page.frames()) {
        try {
          const s = await f.evaluate(() => ({
            audioObjects: (window.__audioObjects || []).map(a => ({
              src: (a.currentSrc || a.src || '').split('/').pop().slice(0, 60),
              t: Number((a.currentTime || 0).toFixed(2)),
              d: Number((a.duration || 0).toFixed(2)),
              paused: a.paused, muted: a.muted, vol: a.volume, rs: a.readyState,
            })),
            // WASM(SDL) 音频真实状态只能从 SDK 只读出口读
            sdk: typeof window.__graciaDebug === 'function' ? window.__graciaDebug() : null,
          }));
          if (s.audioObjects.length || s.sdk) samples.push({ at: i, frame: f.url().split('/').slice(-1)[0].slice(0, 40), ...s });
        } catch (e) { /* race */ }
      }
    }
    const maxT = Math.max(0, ...samples.flatMap(s => (s.audioObjects || []).map(x => x.t)));
    const anyUnmuted = samples.some(s => (s.audioObjects || []).some(x => !x.muted && x.vol > 0));
    const anyPlaying = samples.some(s => s.sdk?.isPlaying);
    const anyAudioEnabled = samples.some(s => s.sdk?.audioEnabled);
    const sdkFinal = samples.length ? samples[samples.length - 1].sdk : null;
    results.push({ name, samples: samples.slice(0, 6), maxCurrentTime: maxT, anyUnmuted, anyPlaying,
                   anyAudioEnabled, sdkFinal,
                   verdict: anyPlaying && anyAudioEnabled ? 'AUDIO_ENABLED_AND_PLAYING' :
                            anyPlaying ? 'PLAYING_AUDIO_DISABLED' : 'NOT_PLAYING' });
    await page.screenshot({ path: `${OUT}/${name}-deep.png` });

    const close = page.getByRole('button', { name: /返回作品墙/ }).first();
    if (await close.count()) await close.click().catch(() => {});
    await page.waitForTimeout(800);
  }

  fs.writeFileSync(`${OUT}/deep.json`, JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
  await browser.close();
})().catch(e => { console.error('FATAL', e); process.exit(1); });
