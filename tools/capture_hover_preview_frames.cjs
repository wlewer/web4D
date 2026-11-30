/**
 * 悬浮预览取帧器：把同源视频 / 海报抽成 12 帧 JPEG，交给 build_hover_previews.py 合成 animated WebP。
 * 只在构建期跑；浏览器必须是同源页面，否则 canvas.toDataURL 会因跨域污染抛 SecurityError。
 * 用法：NODE_PATH=... node tools/capture_hover_preview_frames.cjs <sources.json> <outDir>
 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const [srcFile, outDir] = process.argv.slice(2);
if (!srcFile || !outDir) {
  console.error('usage: node capture_hover_preview_frames.cjs <sources.json> <outDir>');
  process.exit(2);
}
const sources = JSON.parse(fs.readFileSync(srcFile, 'utf8'));
fs.mkdirSync(outDir, { recursive: true });

const W = 480, H = 360, FRAMES = 12, SECONDS = 5;
const BASE = 'http://127.0.0.1:5180';

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 900, height: 600 } });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  const report = [];

  for (const [id, s] of Object.entries(sources)) {
    const dir = path.join(outDir, id);
    fs.mkdirSync(dir, { recursive: true });
    try {
      const result = await page.evaluate(async ({ url, kind, frames: n, seconds, w, h }) => {
        const canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = h;
        const ctx = canvas.getContext('2d');
        const out = [];
        const drawCover = (src, zoom = 1, dx = 0, dy = 0) => {
          const sw = src.naturalWidth || src.videoWidth;
          const sh = src.naturalHeight || src.videoHeight;
          if (!sw || !sh) throw new Error(`no intrinsic size: ${url}`);
          const scale = Math.max(w / sw, h / sh) * zoom;
          const dw = sw * scale, dh = sh * scale;
          const sx = Math.max(0, Math.min(dw - w, (dw - w) / 2 + dx));
          const sy = Math.max(0, Math.min(dh - h, (dh - h) / 2 + dy));
          ctx.drawImage(src, sx, sy, w, h, 0, 0, w, h);
          return canvas.toDataURL('image/jpeg', 0.78);
        };

        const capture = (src, zoom = 1, dx = 0, dy = 0) => {
          const data = drawCover(src, zoom, dx, dy);
          const px = ctx.getImageData(0, 0, w, h).data;
          let sum = 0;
          for (let j = 0; j < px.length; j += 4) sum += px[j] + px[j + 1] + px[j + 2];
          return { data, sum };
        };

        if (kind === 'video') {
          const v = document.createElement('video');
          v.src = url; v.muted = true; v.playsInline = true; v.preload = 'auto';
          // 必须挂到 DOM：分离元素在 Chromium 中 readyState 可达 4 但不真正解码，drawImage 拿到黑帧。
          // 构建期无用户可见，直接可见渲染；opacity/z-index 隐藏会让 Chromium 停更 drawImage 源帧。
          v.style.cssText = 'position:fixed;left:0;top:0;width:480px;height:360px;z-index:9999';
          document.body.appendChild(v);
          await new Promise((resolve, reject) => {
            v.onloadeddata = resolve;
            v.onerror = () => reject(new Error(`video load failed: ${url}`));
            setTimeout(() => reject(new Error(`video timeout: ${url}`)), 20000);
          });
          // 不要逐帧 seek：onseeked 先于解码完成时画布会拿到黑帧（实测 dv-cat/dv-rocket 全黑）。
          v.currentTime = 0;
          v.loop = true;
          await new Promise((resolve) => { v.oncanplay = resolve; setTimeout(resolve, 800); });
          await v.play();
          // 官方预览片头黑场长度不一，轮询到有画面再采，避免整段预览全黑。
          let brightness = 0;
          for (let tryN = 0; tryN < 24; tryN++) {
            brightness = capture(v).sum;
            if (brightness > 3000000) break;
            await new Promise((resolve) => setTimeout(resolve, 300));
          }
          const step = Math.max(250, Math.floor((seconds * 1000) / n));
          for (let i = 0; i < n; i++) {
            out.push(capture(v).data);
            await new Promise((resolve) => setTimeout(resolve, step));
          }
          const ct = v.currentTime;
          v.pause();
          v.remove();
          return { frames: out, brightness, ct };
        } else {
          const img = new Image();
          img.src = url;
          await img.decode();
          for (let i = 0; i < n; i++) {
            const phase = (i / n) * Math.PI * 2;
            ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, h);
            out.push(capture(img, 1.08 + 0.035 * Math.sin(phase), 6 * Math.sin(phase), 4 * Math.cos(phase)).data);
          }
          return { frames: out, brightness: 0, ct: 0 };
        }
      }, { url: s.url, kind: s.kind, frames: FRAMES, seconds: SECONDS, w: W, h: H });

      result.frames.forEach((data, i) => {
        fs.writeFileSync(path.join(dir, `${String(i).padStart(2, '0')}.jpg`),
          Buffer.from(data.split(',')[1], 'base64'));
      });
      report.push({ id, kind: s.kind, frames: result.frames.length, brightness: result.brightness, ct: result.ct, ok: true });
    } catch (e) {
      report.push({ id, kind: s.kind, ok: false, error: String(e).slice(0, 200) });
    }
  }
  await browser.close();
  console.log(JSON.stringify(report, null, 2));
  if (report.some((r) => !r.ok)) process.exit(1);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
