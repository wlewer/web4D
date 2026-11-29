// Gracia 私有流（mint v6 / rigel v4）运行时取证：强制 STORAGE buffer 可拷贝，载入后读回落盘。
// 目的：不依赖原厂私有 codec，先看解压后的高斯属性/分块数据到底长什么样。
// 用法：node verify/gracia_gpu_capture.cjs <streamingId> [waitMs]
const fs = require('fs');
const path = require('path');
const { chromium } = require('C:/Users/boston/.workbuddy/binaries/node/workspace/node_modules/playwright');

const SID = process.argv[2] || '784c5fd3-810f-43bd-8495-5d2ce08998e2';
const WAIT = Number(process.argv[3] || 14000);
const OUT = path.join(__dirname, 'out', 'gracia-capture', SID.slice(0, 8));
fs.mkdirSync(OUT, { recursive: true });

(async () => {
  const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
  const p = await b.newPage({ viewport: { width: 900, height: 600 } });
  await p.addInitScript(() => {
    const bufs = []; window.__bufs = bufs;
    const cb = GPUDevice.prototype.createBuffer;
    GPUDevice.prototype.createBuffer = function (desc) {
      if (desc.usage & GPUBufferUsage.STORAGE) desc = { ...desc, usage: desc.usage | GPUBufferUsage.COPY_SRC };
      const b = cb.call(this, desc);
      b.__meta = { i: bufs.length, size: desc.size, usage: desc.usage, dev: this };
      bufs.push(b);
      return b;
    };
  });
  await p.goto(`http://127.0.0.1:5180/gracia/?stream=${SID}`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(WAIT);

  const fs2 = require('fs');
  await p.exposeFunction('__saveGpu', (name, b64, append) => {
    const f = path.join(OUT, name);
    if (append) fs2.appendFileSync(f, Buffer.from(b64, 'base64'));
    else fs2.writeFileSync(f, Buffer.from(b64, 'base64'));
  });

  const manifest = await p.evaluate(async ({ capMB }) => {
    const dev = window.__bufs[0].__meta.dev;
    const dump = async (buf, off, n, name) => {
      const WIN = 1 << 20;
      let done = 0;
      while (done < n) {
        const sz = Math.min(WIN, n - done);
        const st = dev.createBuffer({ size: sz, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
        const enc = dev.createCommandEncoder();
        enc.copyBufferToBuffer(buf, off + done, st, 0, sz);
        dev.queue.submit([enc.finish()]);
        await st.mapAsync(GPUMapMode.READ);
        const u8 = new Uint8Array(st.getMappedRange()).slice();
        st.unmap(); st.destroy();
        let bin = '';
        const CH = 0x8000;
        for (let i = 0; i < u8.length; i += CH) bin += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
        await window.__saveGpu(name, btoa(bin), done > 0);
        done += sz;
      }
      return true;
    };
    const out = [];
    for (const buf of window.__bufs) {
      const m = buf.__meta;
      if (!(m.usage & GPUBufferUsage.MAP_READ) && !(m.usage & GPUBufferUsage.COPY_SRC)) continue;
      if (m.size < 1024) continue;
      const n = Math.min(m.size, Math.floor(capMB * 1048576 / 16) * 16);
      try {
        const name = `buf-${String(m.i).padStart(2, '0')}-${m.size}.bin`;
        await dump(buf, 0, n, name);
        out.push({ i: m.i, size: m.size, usage: m.usage, bytes: n, file: name });
      } catch (e) {
        out.push({ i: m.i, size: m.size, usage: m.usage, err: String(e).slice(0, 120) });
      }
    }
    return out;
  }, { capMB: 6 });

  fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 1));
  console.log('captured', meta.length, 'buffers ->', OUT);
  await b.close();
})();
