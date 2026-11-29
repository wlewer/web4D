/* .4dgs 容器接线验收（v0.9.28）：
 * P1 HTTP 层案例可达 · P2 浏览器内真解码（Vite 实时编译 TS）· P3 损坏容器阴性 · P4 格式检测 */
const { chromium } = require("playwright");
(async () => {
  const HOST = "http://127.0.0.1:5180";
  const results = [];
  const check = (n, ok, d = "") => results.push(`${ok ? "PASS" : "FAIL"} ${n} :: ${d}`);

  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto(HOST + "/engine/?model=proc", { waitUntil: "load", timeout: 45000 }).catch(() => {});
  await page.waitForTimeout(1500);

  // P1 案例文件 HTTP 可达
  const r = await page.request.get(HOST + "/engine/models/4dgs/native4d-wedding.4dgs");
  const buf = await r.body();
  check("P1 案例容器 HTTP 可达", r.ok() && buf.length === 19254888, `HTTP ${r.status()} bytes=${buf.length}`);

  // P2 浏览器上下文真解码（Vite 实时编译 TS 模块）
  const decoded = await page.evaluate(async () => {
    const { FourDgsLoader } = await import("/engine/src/io/four_dgs_loader.ts");
    const { detectGaussianFormat } = await import("/engine/src/io/index.ts");
    const loader = new FourDgsLoader();
    const res = await fetch("/engine/models/4dgs/native4d-wedding.4dgs");
    const ab = await res.arrayBuffer();
    const data = await loader.loadBuffer(ab, undefined, "model.4dgs");
    const n = loader.lastNative4D;
    const gb = typeof data.gaussianBuffer === "function" ? data.gaussianBuffer() : data.gaussianBuffer;
    const sb = typeof data.shCoefsBuffer === "function" ? data.shCoefsBuffer() : data.shCoefsBuffer;
    const np = typeof data.numPoints === "function" ? data.numPoints() : data.numPoints;
    return {
      points: np,
      shDegree: data.shDegree,
      gaussBytes: gb.byteLength,
      shBytes: sb.byteLength,
      bbox: typeof data.bbox === "function" ? data.bbox() : data.bbox,
      motionBytes: n ? n.motionBin.byteLength : 0,
      motionPoints: n ? n.points : 0,
      fmt: detectGaussianFormat("x.4dgs"),
    };
  }).catch((e) => ({ error: String(e).slice(0, 160) }));
  if (decoded.error) {
    check("P2 容器真解码", false, decoded.error);
  } else {
    const n = decoded.points;
    check("P2 容器真解码（点数/缓冲布局）",
      n === 400000 && decoded.gaussBytes === n * 20 && decoded.shBytes === n * 96,
      `points=${n} gauss=${decoded.gaussBytes}(期望 ${n * 20}) sh=${decoded.shBytes}(期望 ${n * 96}) fmt=${decoded.fmt}`);
    check("P2b 原生 4D 运动学（motion.bin 契约字节）",
      decoded.motionBytes === n * 12 && decoded.motionPoints === n,
      `motion=${decoded.motionBytes}(期望 ${n * 12}) points=${decoded.motionPoints}`);
    check("P2c bbox 合理（非空/非发散）",
      decoded.bbox.min.every(v => isFinite(v)) && decoded.bbox.max.every(v => isFinite(v)) &&
      decoded.bbox.max[0] > decoded.bbox.min[0],
      `min=[${decoded.bbox.min.map(v => v.toFixed(2))}] max=[${decoded.bbox.max.map(v => v.toFixed(2))}]`);
  }

  // P3 阴性：损坏容器必须抛错（不能静默出空模型）
  const broken = await page.evaluate(async () => {
    const { FourDgsLoader } = await import("/engine/src/io/four_dgs_loader.ts");
    const bad = new Uint8Array(256);
    bad[0] = 0x58; bad[1] = 0x58; bad[2] = 0x58; bad[3] = 0x58; // magic 改坏
    try { await new FourDgsLoader().loadBuffer(bad.buffer, undefined, "x.4dgs"); return "no-throw"; }
    catch (e) { return e.message.slice(0, 60); }
  });
  check("P3 阴性：损坏容器必抛", broken !== "no-throw" && /容器|magic|格式/.test(broken), broken);

  // P4 静态判据：accept 与案例下拉接线
  const html = await page.content();
  check("P4 fileInput accept 含 .4dgs", html.includes(".ksplat,.4dgs") || html.includes(".ksplat, .4dgs") || /accept="[^"]*\.4dgs/.test(html), "");

  console.log(results.join("\n"));
  const pass = results.filter(x => x.startsWith("PASS")).length;
  console.log(`\n${pass}/${results.length} -> .4dgs 接线验收`);
  await browser.close();
  process.exit(pass === results.length ? 0 : 1);
})();
