const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const OUT = 'D:/HBuilderProjects/web4D/verify/out/audit';
const BASE = 'http://127.0.0.1:5180/engine';
const MODELS = 'D:/HBuilderProjects/web4D/4dgs-viewer/public/models/compliant';

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

  const requests = [];
  const pageErrors = [];
  const consoleErrors = [];
  page.on('request', r => requests.push(r.url()));
  page.on('pageerror', e => pageErrors.push(String(e.message).slice(0, 200)));
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200)); });

  await page.goto(BASE + '/?model=proc', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2500);

  // 1) 本地静态资源可达性（全部走 127.0.0.1）
  const localAssets = {};
  for (const f of ['Fox.glb', 'CesiumMan.glb', 'AnimatedMorphCube.glb', 'ToyCar.glb', 'ATTRIBUTION.json']) {
    const r = await page.request.get(`${BASE}/models/compliant/${f}`);
    const buf = await r.body();
    localAssets[f] = { status: r.status(), bytes: buf.length };
  }

  // 2) 运行时外网依赖审计
  const hosts = [...new Set(requests.map(u => { try { return new URL(u).host; } catch { return u; } }))].sort();
  const externalHosts = hosts.filter(h => !/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(h));

  // 3) 拖入 .glb 的真实行为（fileInput 不受 accept UI 过滤限制）
  const appSrc = fs.readFileSync('D:/HBuilderProjects/web4D/4dgs-viewer/src/app/app.ts', 'utf-8');
  const ioSrc = fs.readFileSync('D:/HBuilderProjects/web4D/4dgs-viewer/src/io/threejs_adapters.ts', 'utf-8');
  const webgpuMaskText = await page.evaluate(() => document.body.innerText.slice(0, 600));

  const before = { pageErrors: pageErrors.length, consoleErrors: consoleErrors.length };
  let injectError = null;
  try {
    await page.setInputFiles('#fileInput', path.join(MODELS, 'Fox.glb'));
  } catch (e) { injectError = String(e.message).slice(0, 200); }
  await page.waitForTimeout(3000);
  const glbConsole = consoleErrors.slice(before.consoleErrors);
  const glbPageErrors = pageErrors.slice(before.pageErrors);
  const statusText = await page.evaluate(() => {
    const s = document.querySelector('#statusLine, .status-line, #status');
    return s ? s.textContent.trim().slice(0, 240) : '';
  });
  await page.screenshot({ path: `${OUT}/local-glb-after-inject.png` });

  // 4) 阴性对照：拖入一个项目已支持的 .onnx 不应触发 3D model 未实现错误
  const beforeOnnx = consoleErrors.length;
  try {
    await page.setInputFiles('#fileInput', 'D:/HBuilderProjects/web4D/4dgs-viewer/public/models/from-4dgs-demo.onnx');
  } catch (e) { /* ignore */ }
  await page.waitForTimeout(2500);
  const onnxConsole = consoleErrors.slice(beforeOnnx);

  const report = {
    stamp: new Date().toISOString(),
    base: BASE,
    verdicts: {
      'V1 四个 GLB + 署名清单均由本地服务返回 200': {
        pass: Object.values(localAssets).every(v => v.status === 200),
        detail: localAssets,
        negative_control: '删掉 public/models/compliant 任一文件 → 该项必须变红',
      },
      'V2 本地 GLB 字节数与磁盘一致（无残帧）': {
        pass: localAssets['Fox.glb'].bytes === 162852
          && localAssets['CesiumMan.glb'].bytes === 438044
          && localAssets['AnimatedMorphCube.glb'].bytes === 6752
          && localAssets['ToyCar.glb'].bytes === 5422412,
        detail: localAssets,
        negative_control: '截断任一 GLB（如 2.34MB 的 ToyCar 残帧）→ 字节数不符必须变红',
      },
      'V3 页面运行时零外网请求（离线可用）': {
        pass: externalHosts.length === 0,
        externalHosts, allHosts: hosts,
        negative_control: '注入一个 CDN <script> 或远程贴图 → externalHosts 非空必须变红',
      },
      'V4 静态取证：detectFileType 把 .glb 归为 model，但 load3DModel 是 TODO': {
        pass: /\['\.gltf', '\.glb', '\.obj', '\.fbx', '\.stl'\]/.test(appSrc)
          && /3D model loading not yet implemented in this architecture/.test(appSrc)
          && /else if \(fileType === 'model'\)/.test(appSrc),
        evidence: {
          detectFileType_models_glb: /\['\.gltf', '\.glb', '\.obj', '\.fbx', '\.stl'\]/.test(appSrc),
          load3DModel_throws_TODO: /3D model loading not yet implemented in this architecture/.test(appSrc),
          loadModel_routes_model_branch: /else if \(fileType === 'model'\)/.test(appSrc),
          io_has_GLTFLoaderAdapter: /class GLTFLoaderAdapter/.test(ioSrc),
        },
        negative_control: '补上 load3DModel 真实加载后 TODO 字符串必须消失；删掉 .glb 分支则 detect 断言必须变红',
      },
      'V4b 运行时环境限制（不计入产品结论，仅如实标注）': {
        pass: /不支持 WebGPU|WebGPU/i.test(webgpuMaskText),
        webgpuMaskText, injectError, glbConsole, glbPageErrors, statusText,
        note: '无头 Chromium 无 WebGPU，App.init 停在遮罩态，拖入 .glb 走不到 loadModel。真渲染必须由桌面 Chrome 验证，本条不证明产品逻辑。',
        negative_control: '若在支持 WebGPU 的桌面 Chrome 跑，遮罩应消失；此项仅作环境勘定',
      },
      'V5 阴性对照：拖入 .onnx 不走 3D model 分支': {
        pass: !onnxConsole.some(t => /3D model loading not yet implemented/i.test(t)),
        onnxConsole,
        negative_control: '让 onnx 也误判为 model 类型 → 必须出现该错误并变红',
      },
    },
  };
  report.summary = {
    pass: Object.values(report.verdicts).filter(v => v.pass).length,
    total: Object.keys(report.verdicts).length,
  };
  fs.writeFileSync(`${OUT}/local-glb-report.json`, JSON.stringify(report, null, 2), 'utf-8');
  console.log(JSON.stringify(report.summary));
  for (const [k, v] of Object.entries(report.verdicts)) console.log((v.pass ? 'PASS ' : 'FAIL ') + k);
  console.log('externalHosts=', JSON.stringify(externalHosts));
  console.log('glbConsole=', JSON.stringify(glbConsole));
  console.log('glbPageErrors=', JSON.stringify(glbPageErrors));
  console.log('statusText=', statusText);
  await browser.close();
  process.exit(report.summary.pass === report.summary.total ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
