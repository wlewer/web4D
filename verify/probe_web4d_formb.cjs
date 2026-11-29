/* 形态 B 预检：模拟 web3D /app/web4d/ 前缀下的运行时验收 */
const { chromium } = require("playwright");
(async () => {
  const BASE = "http://127.0.0.1:8899/app/web4d";
  const results = [];
  const check = (name, ok, detail = "") => {
    results.push(`${ok ? "PASS" : "FAIL"} ${name} :: ${detail}`);
  };

  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

  // 资源取证：全部请求状态与外域
  const bad = [], foreign = [];
  page.on("response", (r) => {
    const u = new URL(r.url());
    if (!/^https?:$/.test(u.protocol)) return;   // data:/blob: 无 host，不参与外域判定
    if (u.host !== "127.0.0.1:8899") { foreign.push(u.host); return; }
    if (r.status() >= 400) bad.push(`${r.status()} ${u.pathname}`);
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));

  // 1) 主入口
  await page.goto(`${BASE}/index.html`, { timeout: 30000, waitUntil: "networkidle" }).catch((e) => errors.push("goto:" + e));
  check("主入口 index.html 加载", !errors.length || errors.every(e => /WebGPU|webgpu/.test(e)), `pageErrors=${errors.length}（WebGPU 缺失属无头环境已知）`);

  // 2) 关键资源探活
  for (const p of ["/assets-lab.html", "/models/compliant/MANIFEST.json", "/models/compliant/Fox.glb", "/models/web4d-4dgs.onnx", "/models/compliant/posters/Fox.png"]) {
    const r = await page.request.get(BASE + p);
    check(`资源 ${p}`, r.ok(), `HTTP ${r.status()} ${r.headers()["content-type"] || ""}`);
  }

  // 3) 资产实验室整页（MANIFEST fetch + 海报网格）
  errors.length = 0;
  await page.goto(`${BASE}/assets-lab.html`, { timeout: 30000, waitUntil: "networkidle" }).catch((e) => errors.push("goto:" + e));
  await page.waitForTimeout(3000);
  const glbCount = await page.evaluate(() => document.querySelectorAll("img").length).catch(() => 0);
  check("实验室页整页加载", !errors.length, `海报 img=${glbCount} pageErrors=${errors.length}`);

  // 4) 汇总
  const badReq = bad.filter((b) => !/onnx_dummy/.test(b));   // 上游 dummy fallback 已知边界
  check("零 4xx/5xx 请求", badReq.length === 0, badReq.slice(0, 5).join(" | ") || "clean");
  check("零外部域", foreign.length === 0, foreign.slice(0, 3).join(","));

  console.log(results.join("\n"));
  console.log(`\n${results.filter(r => r.startsWith("PASS")).length}/${results.length} -> web4d 形态B 预检`);
  await browser.close();
  process.exit(results.every(r => r.startsWith("PASS")) ? 0 : 1);
})();
