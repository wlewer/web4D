#!/usr/bin/env node
/**
 * 嵌入协议 v1 · 运行时验收（真 iframe、真 postMessage、真 Shadow DOM）
 * ================================================================
 *
 * 为什么协议单测不够：`check_embed_protocol.mjs` 证明的是「校验函数对」，
 * 证明不了「消息真的穿过了 iframe 边界」「Promise 真的在等回执」「超时真的会 reject」。
 * 跨 iframe 的失败模式恰恰全在后半段：origin 被丢、contentWindow 拿不到、
 * 时序倒置（ready 先于 hello）、ack 丢了永远不 reject。
 *
 * 判据结构：**每个正向能力都配一条阴性对照**。
 *   - 正向：mock 正常 → 命令有回执、时间在走、元素能 ready
 *   - 阴性：mock 不 ack / 版本 +1 / 不握手 / 无 GPU → 必须分别变成
 *           E_TIMEOUT / E_VERSION / E_TIMEOUT / E_NO_WEBGPU
 *     如果某条阴性对照"照样通过"，说明判据是恒真的，等于没测。
 *
 * 真播放器那一条：沙箱/CI 可能没有 WebGPU，所以断言写成
 *   「要么 ready 且点数 > 0 且资产 URL 就是宿主注入的那个；要么 error 且 code 必须是 E_NO_WEBGPU」
 * 两条都是**确定的结论**，没有"跳过"。真机有 GPU 时走前者，顺带证明 `?asset=` 注入生效。
 *
 * 用法：
 *   node verify/check_embed_runtime.mjs
 *   node verify/check_embed_runtime.mjs --headed   # 看画面
 */

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const VIEWER = path.join(ROOT, '4dgs-viewer');
const BASE = 'http://127.0.0.1:5180/engine';
const ARGS = process.argv.slice(2);
const HEADED = ARGS.includes('--headed');

const PW = process.env.PLAYWRIGHT_PATH
  || 'C:/Users/boston/.workbuddy/binaries/node/workspace/node_modules/playwright';

const failures = [];
let total = 0;
function check(name, ok, detail = '') {
  total++;
  console.log(`  [${ok ? '✓' : '✗'}] ${name}${detail ? '  ' + detail : ''}`);
  if (!ok) failures.push(name);
}
const section = (t) => console.log(`\n${t}`);

/** 起 vite dev（已经起着就复用，退出时不杀别人的进程） */
async function ensureServer() {
  try {
    const r = await fetch(BASE + '/', { signal: AbortSignal.timeout(1500) });
    if (r.ok) {
      console.log(`复用已运行的 vite：${BASE}`);
      return null;
    }
  } catch {
    /* 没起，往下走 */
  }
  const viteJs = path.join(VIEWER, 'node_modules', 'vite', 'bin', 'vite.js');
  if (!fs.existsSync(viteJs)) throw new Error(`找不到 vite：${viteJs}`);
  console.log(`启动 vite dev：${BASE}`);
  const child = spawn(process.execPath, [viteJs, '--port', '3001', '--host', '127.0.0.1'], {
    cwd: VIEWER,
    stdio: 'ignore',
    detached: false,
  });
  const deadline = Date.now() + 40000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 400));
    try {
      const r = await fetch(BASE + '/', { signal: AbortSignal.timeout(1000) });
      if (r.ok) return child;
    } catch {
      /* 还没好 */
    }
  }
  child.kill();
  throw new Error('vite dev 启动超时');
}

/** 组装示例页 URL */
function demoUrl({ viewer, timeout = 8000, asset = '/engine/models/web4d-4dgs.onnx', duration = 11, auto = 0, extra = {} }) {
  const q = new URLSearchParams({
    auto: String(auto),
    viewer,
    asset,
    duration: String(duration),
    timeout: String(timeout),
    ...extra,
  });
  return `${BASE}/embed-demo.html?${q.toString()}`;
}

async function main() {
  console.log('='.repeat(78));
  console.log('web4D 嵌入协议 v1 · 运行时验收');
  console.log('='.repeat(78));

  // ---- 0. SDK 可独立打包 ----
  section('[0] SDK 独立构建（宿主能 install 的前提）');
  {
    const out = path.join(VIEWER, 'dist-sdk', 'web4d-player.js');
    fs.rmSync(path.dirname(out), { recursive: true, force: true });
    const { execFileSync } = await import('node:child_process');
    try {
      execFileSync(process.execPath, [
        path.join(VIEWER, 'node_modules', 'vite', 'bin', 'vite.js'),
        'build', '--config', 'vite.sdk.config.ts', '--logLevel', 'warn',
      ], { cwd: VIEWER, stdio: 'pipe' });
      const size = fs.statSync(out).size;
      const code = fs.readFileSync(out, 'utf8');
      const head = code.slice(0, 4000);
      check('0.1 vite lib 构建产出 dist-sdk/web4d-player.js', fs.existsSync(out), `${(size / 1024).toFixed(1)} KB`);
      // ESM 判据看整份文件：rollup 的 `export { ... }` 在文件尾部，只看开头会假红
      check('0.2 产物是 ESM（尾部有 export 语句，不是 IIFE/UMD）',
        /\nexport\s*\{/.test(code) && !/typeof exports/.test(head));
      check('0.3 产物无外部依赖（不 import three / onnxruntime）',
        !/from\s*['"]three['"]|onnxruntime/.test(head));
      // 这一条抓的是「class X extends HTMLElement 写在顶层」这类致命集成缺陷：
      // Next/Nuxt/uni-app 的 SSR 会在服务端 import 这个包，顶层碰 DOM 就白屏。
      const { pathToFileURL } = await import('node:url');
      let importErr = null;
      try {
        await import(pathToFileURL(out).href);
      } catch (e) {
        importErr = e;
      }
      check('0.4 无 DOM 环境（Node / SSR）能 import —— 顶层不碰 document/HTMLElement',
        importErr === null, importErr ? String(importErr).slice(0, 160) : '');
    } catch (e) {
      check('0.1 vite lib 构建产出 dist-sdk/web4d-player.js', false, String(e).slice(0, 200));
    }
  }

  const server = await ensureServer();
  const { chromium } = require(PW);
  const browser = await chromium.launch({
    headless: !HEADED,
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
  });

  const newPage = async () => {
    const page = await browser.newPage({ viewport: { width: 1200, height: 760 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
    return { page, errors };
  };

  const bootDemo = async (page, opts) => page.evaluate(async (o) => {
    try {
      return { ok: true, info: await window.__demo.boot(o) };
    } catch (e) {
      return { ok: false, code: e && e.code ? e.code : null, message: String(e && e.message ? e.message : e) };
    }
  }, opts);

  try {
    // ---- 1. 正常链路：ready 先到 ----
    section('[1] 正常链路（假播放器，ready 先于 hello）');
    {
      const { page, errors } = await newPage();
      await page.goto(demoUrl({ viewer: '/engine/embed-mock.html' }), { waitUntil: 'load' });
      await page.waitForFunction(() => !!window.__demo, { timeout: 15000 });
      const r = await bootDemo(page, {});
      check('1.1 create() 直接拿到 ready 的实例', r.ok === true, r.ok ? '' : `${r.code} ${r.message}`);
      if (r.ok) {
        const i = r.info;
        check('1.2 握手拿到 capabilities（protocolVersion=1）', i.caps && i.caps.protocolVersion === 1);
        check('1.3 点数来自播放器上报（123456）', i.pointCount === 123456, String(i.pointCount));
        check('1.4 资产信息完整（backend/duration）',
          i.asset && i.asset.backend === 'native4d' && i.asset.duration === 11);
        check('1.5 状态机 = ready', i.state === 'ready', i.state);
        // 替身刻意上报一个「不是真品牌」的指纹：如果 SDK 把 brand 写死成常量，
        // 这里就会读到真品牌而变红。这条是 E6b（协议层透传）的运行时对偶。
        const brand = await page.evaluate(() => window.__demo.player.getBrand());
        check('1.6 brand 原样来自播放器（不是 SDK 写死的常量）',
          brand === '000000000000000000000000000000aa', String(brand));
      }
      check('1.7 页面无 JS 错误', errors.length === 0, errors.join(' | '));
      await page.close();
    }

    // ---- 2. 时序倒置：capabilities 先到 ----
    section('[2] 时序倒置（capabilities 先于 ready）');
    {
      const { page } = await newPage();
      await page.goto(demoUrl({ viewer: '/engine/embed-mock.html?eager=0&readyDelay=500' }), { waitUntil: 'load' });
      await page.waitForFunction(() => !!window.__demo, { timeout: 15000 });
      const r = await bootDemo(page, {});
      check('2.1 另一条时序同样能 ready（不是只测到一条路径）', r.ok === true && r.info.state === 'ready',
        r.ok ? r.info.state : `${r.code} ${r.message}`);
      await page.close();
    }

    // ---- 3. 命令语义 ----
    section('[3] 命令语义（回执 / 帧流 / 时钟让位）');
    {
      const { page } = await newPage();
      await page.goto(demoUrl({ viewer: '/engine/embed-mock.html' }), { waitUntil: 'load' });
      await page.waitForFunction(() => !!window.__demo, { timeout: 15000 });
      await bootDemo(page, {});

      const seekRes = await page.evaluate(async () => {
        try { return { ok: true, t: await window.__demo.player.seek(0.5) }; }
        catch (e) { return { ok: false, code: e.code, message: String(e.message) }; }
      });
      check('3.1 seek() 拿到回执且换算出正确 t=0.5', seekRes.ok && Math.abs(seekRes.t - 0.5) < 1e-6,
        JSON.stringify(seekRes));

      await page.evaluate(() => window.__demo.player.setView(0.25));
      await page.waitForTimeout(200);
      const mockView = await (async () => {
        const f = mockFrame(page);
        return f ? f.evaluate(() => (window.__mockState ? window.__mockState.view : null)) : null;
      })();
      check('3.2 setView 真的穿过了 iframe 边界（替身侧读到 0.25）',
        mockView !== null && Math.abs(mockView - 0.25) < 1e-6, String(mockView));

      const t0 = await mockFrameT(page);
      await page.evaluate(() => window.__demo.player.play());
      await page.waitForTimeout(500);
      const t1 = await mockFrameT(page);
      check('3.3 play() 之后宿主时钟在发帧（替身侧 t 前进）', t0 !== null && t1 !== null && t1 > t0,
        `${t0} → ${t1}`);

      await page.evaluate(() => window.__demo.player.pause());
      await page.waitForTimeout(400);
      const t2 = await mockFrameT(page);
      await page.waitForTimeout(400);
      const t3 = await mockFrameT(page);
      check('3.4 pause() 之后 t 不再变（没有第二个时钟在偷偷跑）',
        t2 !== null && t3 !== null && Math.abs(t3 - t2) < 1e-6, `${t2} → ${t3}`);

      const stats = await page.evaluate(() => window.__demo.state.logs.length > 0);
      check('3.5 事件订阅有实际回调（state/progress 至少触发过一次）', stats === true);
      await page.close();
    }

    // ---- 4. 阴性对照：不 ack ----
    section('[4] 阴性对照 A：播放器不回执 → 命令必须超时，不能永远挂着');
    {
      const { page } = await newPage();
      await page.goto(demoUrl({ viewer: '/engine/embed-mock.html?mode=noack', timeout: 6000 }), { waitUntil: 'load' });
      await page.waitForFunction(() => !!window.__demo, { timeout: 15000 });
      const boot = await bootDemo(page, {});
      check('4.1 不 ack 也能连上（ready/capabilities 是单向事件，不依赖回执）', boot.ok === true);
      const r = await page.evaluate(async () => {
        const t = Date.now();
        try { await window.__demo.player.seek(0.3); return { ok: true }; }
        catch (e) { return { ok: false, code: e.code, message: String(e.message), ms: Date.now() - t }; }
      });
      check('4.2 seek() 必须以 E_TIMEOUT reject', r.ok === false && r.code === 'E_TIMEOUT', JSON.stringify(r));
      check('4.3 超时真的等了（≥1s），不是瞬间失败', (r.ms ?? 0) >= 800, `${r.ms}ms`);
      await page.close();
    }

    // ---- 5. 阴性对照：版本不匹配 ----
    section('[5] 阴性对照 B：协议版本 +1 → 必须 E_VERSION，不许宽容解析');
    {
      const { page } = await newPage();
      await page.goto(demoUrl({ viewer: '/engine/embed-mock.html?mode=v2', timeout: 6000 }), { waitUntil: 'load' });
      await page.waitForFunction(() => !!window.__demo, { timeout: 15000 });
      const r = await bootDemo(page, {});
      check('5.1 create() 以 E_VERSION reject', r.ok === false && r.code === 'E_VERSION',
        r.ok ? '竟然连上了！' : `${r.code} ${r.message}`);
      await page.close();
    }

    // ---- 6. 阴性对照：不握手 ----
    section('[6] 阴性对照 C：播放器不回应 hello → create() 必须超时（不许假 ready）');
    {
      const { page } = await newPage();
      await page.goto(demoUrl({ viewer: '/engine/embed-mock.html?mode=nohello', timeout: 1500 }), { waitUntil: 'load' });
      await page.waitForFunction(() => !!window.__demo, { timeout: 15000 });
      const r = await bootDemo(page, {});
      check('6.1 create() 以 E_TIMEOUT reject', r.ok === false && r.code === 'E_TIMEOUT',
        r.ok ? '竟然连上了！' : `${r.code} ${r.message}`);
      await page.close();
    }

    // ---- 7. 阴性对照：无 WebGPU ----
    section('[7] 阴性对照 D：播放器报 E_NO_WEBGPU → 宿主必须拿到这个码，而不是笼统的"加载失败"');
    {
      const { page } = await newPage();
      await page.goto(demoUrl({ viewer: '/engine/embed-mock.html?mode=nowebgpu&eager=0', timeout: 4000 }), { waitUntil: 'load' });
      await page.waitForFunction(() => !!window.__demo, { timeout: 15000 });
      const r = await bootDemo(page, {});
      check('7.1 create() 以 E_NO_WEBGPU reject', r.ok === false && r.code === 'E_NO_WEBGPU',
        r.ok ? '竟然连上了！' : `${r.code} ${r.message}`);
      await page.close();
    }

    // ---- 8. origin 白名单（真播放器，阳性 + 阴性） ----
    section('[8] origin 白名单（真播放器侧强制）：白名单不匹配 → 一条回包都没有');
    {
      const { page } = await newPage();
      // 载体页必须「自己一句话都不发」。之前用 /embed-mock.html 当载体，
      // 它启动就把 ready 发给自己的 parent（顶层页的 parent 就是它自己），
      // 于是阴性对照收到一条凭空出现的 ready —— 判据假红。
      await page.goto(BASE + '/embed-demo.html?auto=0', { waitUntil: 'load' });
      const probe = async (hostOrigin) => page.evaluate(async (ho) => {
        const f = document.createElement('iframe');
        f.style.cssText = 'width:320px;height:200px';
        f.src = '/engine/?embed=1&model=proc' + (ho ? `&hostOrigin=${encodeURIComponent(ho)}` : '');
        document.body.appendChild(f);
        const got = [];
        const onMsg = (e) => { if (e.data && e.data.__web4d === 'viewer') got.push(e.data.type); };
        window.addEventListener('message', onMsg);
        await new Promise((r) => setTimeout(r, 1200));
        // 主动握手一次：如果 origin 校验失效，这里一定会换回 capabilities
        try {
          f.contentWindow.postMessage({ __web4d: 'host', v: 1, type: 'hello', requestId: 'probe-1' }, '*');
        } catch {
          /* 忽略 */
        }
        await new Promise((r) => setTimeout(r, 2200));
        window.removeEventListener('message', onMsg);
        f.remove();
        return got;
      }, hostOrigin);

      const blocked = await probe('https://example.invalid');
      check('8.1 阴性：白名单指向别的域名 → 0 条回包（请求被静默丢弃）',
        blocked.length === 0, JSON.stringify(blocked));

      const allowed = await probe(null);
      check('8.2 阳性：不指定白名单时按 referrer 推导 → 有回包（证明 8.1 的 0 条不是"播放器坏了"）',
        allowed.length > 0, JSON.stringify(allowed));
      await page.close();
    }

    // ---- 9. 真播放器 + 宿主注入资产 ----
    section('[9] 真播放器 + ?asset= 注入（不依赖 GPU 也能得出确定结论）');
    {
      const { page } = await newPage();
      const url = demoUrl({ viewer: '/engine/', timeout: 30000, asset: '/engine/models/web4d-4dgs.onnx', duration: 8 });
      await page.goto(url, { waitUntil: 'load' });
      await page.waitForFunction(() => !!window.__demo, { timeout: 15000 });
      const r = await bootDemo(page, {});
      if (r.ok) {
        check('9.1 真播放器 ready（有 GPU 的环境）', r.info.state === 'ready', r.info.state);
        check('9.2 点数 > 0', r.info.pointCount > 0, String(r.info.pointCount));
        check('9.3 加载的资产 URL 就是宿主注入的那个（?asset= 生效，没退回内置表）',
          String(r.info.asset && r.info.asset.main).includes('/engine/models/web4d-4dgs.onnx'),
          String(r.info.asset && r.info.asset.main));
        check('9.4 时长来自 ?duration=（8s）', r.info.asset.duration === 8, String(r.info.asset.duration));
        // 品牌指纹从源码里读，不在这里复制一份常量：复制就等于「改源码忘了改判据」也照样绿
        const brandSrc = fs.readFileSync(path.join(VIEWER, 'src', 'embed', 'protocol.ts'), 'utf8');
        const wantBrand = (/export const BRAND_ID = '([0-9a-f]{32})'/.exec(brandSrc) || [])[1];
        const gotBrand = await page.evaluate(() => window.__demo.player.getBrand());
        check('9.5 真播放器上报的品牌指纹 == 源码里的 BRAND_ID',
          !!wantBrand && gotBrand === wantBrand, `${gotBrand} vs ${wantBrand}`);
        check('9.6 真播放器品牌 ≠ 替身品牌（确认这是真播放器，不是又连回替身）',
          gotBrand && gotBrand !== '000000000000000000000000000000aa');
        await page.screenshot({ path: path.join(ROOT, 'verify', 'embed-real-ready.png') });
        console.log('      （有 GPU，走 ready 分支）');
      } else {
        check('9.1 真播放器明确报 E_NO_WEBGPU（无 GPU 环境）', r.code === 'E_NO_WEBGPU',
          `${r.code} ${r.message}`);
        console.log('      （本机无 WebGPU，走错误分支；真机复跑同一条会走 9.1 ready）');
      }
      await page.close();
    }

    // ---- 10. <web4d-player> 自定义元素 ----
    section('[10] <web4d-player> 元素（Shadow DOM 隔离 + 降级层）');
    {
      const { page } = await newPage();
      await page.goto(demoUrl({ viewer: '/engine/embed-mock.html', auto: 0 }), { waitUntil: 'load' });
      await page.waitForFunction(() => !!window.__demo, { timeout: 15000 });

      const el = await page.evaluate(async () => {
        const e = document.createElement('web4d-player');
        e.setAttribute('src', '/engine/models/web4d-4dgs.onnx');
        e.setAttribute('duration', '11');
        e.setAttribute('viewer-url', '/engine/embed-mock.html');
        e.setAttribute('controls', '');
        e.style.cssText = 'position:fixed;left:0;top:0;width:420px;height:240px;z-index:9999';
        document.body.appendChild(e);
        const res = await new Promise((resolve) => {
          const timer = setTimeout(() => resolve({ ok: false, why: 'timeout' }), 12000);
          e.addEventListener('web4d-ready', (ev) => {
            clearTimeout(timer);
            resolve({ ok: true, pointCount: ev.detail.pointCount, backend: ev.detail.asset && ev.detail.asset.backend });
          }, { once: true });
          e.addEventListener('web4d-error', (ev) => {
            clearTimeout(timer);
            resolve({ ok: false, why: ev.detail.code });
          }, { once: true });
        });
        const slider = e.shadowRoot.querySelector('input[type="range"]');
        const cs = slider ? getComputedStyle(slider) : null;
        return {
          ...res,
          state: e.state,
          hasShadow: !!e.shadowRoot,
          sliderHeight: cs ? cs.height : null,
          hostSliderRule: (() => {
            // 宿主页故意给 input[type=range] 加了 18px 高 + 粉色描边
            const probe = document.createElement('input');
            probe.type = 'range';
            document.body.appendChild(probe);
            const h = getComputedStyle(probe).height;
            probe.remove();
            return h;
          })(),
        };
      });

      check('10.1 元素 fires web4d-ready', el.ok === true, JSON.stringify(el).slice(0, 160));
      check('10.2 元素内部状态 = ready', el.state === 'ready', String(el.state));
      check('10.3 Shadow DOM 生效', el.hasShadow === true);
      check('10.4 Shadow DOM 内控件没被宿主样式污染（宿主 18px / 内部 4px）',
        el.sliderHeight === '4px' && el.hostSliderRule === '18px',
        `内部=${el.sliderHeight} 宿主=${el.hostSliderRule}`);
      await page.screenshot({ path: path.join(ROOT, 'verify', 'embed-element.png') });

      // 阴性对照：换成无 GPU 的替身 → 必须 fire web4d-error 且码正确
      const bad = await page.evaluate(async () => {
        document.querySelectorAll('web4d-player').forEach((n) => n.remove());
        const e = document.createElement('web4d-player');
        e.setAttribute('src', '/engine/models/web4d-4dgs.onnx');
        e.setAttribute('duration', '11');
        e.setAttribute('viewer-url', '/engine/embed-mock.html?mode=nowebgpu&eager=0');
        e.style.cssText = 'position:fixed;left:0;top:0;width:320px;height:200px;z-index:9999';
        document.body.appendChild(e);
        return new Promise((resolve) => {
          const timer = setTimeout(() => resolve({ ok: false, why: 'timeout' }), 10000);
          e.addEventListener('web4d-error', (ev) => {
            clearTimeout(timer);
            const overlay = e.shadowRoot.querySelector('.overlay');
            resolve({
              ok: true,
              code: ev.detail.code,
              overlayVisible: overlay && !overlay.hidden,
              overlayText: overlay ? overlay.textContent.trim().slice(0, 60) : null,
            });
          }, { once: true });
        });
      });
      check('10.5 阴性：无 GPU 时 fire web4d-error 且 code=E_NO_WEBGPU',
        bad.ok === true && bad.code === 'E_NO_WEBGPU', JSON.stringify(bad));
      check('10.6 降级层真的显示给用户（overlay 可见 + 文案是中文错误说明）',
        bad.overlayVisible === true && /WebGPU/.test(String(bad.overlayText)), String(bad.overlayText));
      await page.close();
    }
  } finally {
    await browser.close();
    if (server) {
      server.kill();
      console.log('\n已停止临时 vite dev');
    }
  }

  console.log('\n' + '='.repeat(78));
  if (failures.length) {
    console.log(`结果：${total - failures.length}/${total} 通过，${failures.length} 项失败`);
    failures.forEach((f) => console.log(`  ✗ ${f}`));
    process.exitCode = 1;
  } else {
    console.log(`结果：${total}/${total} 全部通过`);
  }
}

/**
 * 找 iframe 里的替身 frame —— **必须排除主 frame**。
 * 主 frame 的 URL 是 `embed-demo.html?viewer=%2Fembed-mock.html…`，字面上也含
 * `embed-mock.html`；用 `frames().find(url.includes(...))` 会命中主 frame，
 * 然后读到一堆 undefined（这个坑真踩过，判据于是变成"永远读不到值"）。
 */
function mockFrame(page) {
  return page.frames().find((f) => f !== page.mainFrame() && f.url().includes('embed-mock.html')) || null;
}

/** 读替身侧的当前 t（证明帧真的到了 iframe 里） */
async function mockFrameT(page) {
  const f = mockFrame(page);
  if (!f) return null;
  try {
    return await f.evaluate(() => (window.__mockState ? window.__mockState.t : null));
  } catch {
    return null;
  }
}

main().catch((e) => {
  console.error('\n验收脚本异常：', e);
  process.exitCode = 1;
});
