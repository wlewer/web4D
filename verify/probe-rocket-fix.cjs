// 尝试用软件 Vulkan(SwiftShader) 在无 GPU 环境跑起 WebGPU，验证坐标校正方向
const { chromium } = require("playwright");

const CASES = ["none", "y", "rotx", "rotz"];

(async () => {
  const browser = await chromium.launch({
    headless: true,
    args: [
      "--enable-unsafe-swiftshader",
      "--use-angle=swiftshader",
      "--enable-features=Vulkan",
      "--use-vulkan=swiftshader",
      "--disable-vulkan-surface",
      "--ignore-gpu-blocklist",
    ],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
  page.on("console", (m) => {
    const t = m.text();
    if (/web4D|WebGPU|error|fail/i.test(t)) console.log("[console]", t.slice(0, 200));
  });

  await page.goto("http://127.0.0.1:5180/engine/?model=rocket&fix=none", { waitUntil: "load" });
  const gpu = await page.evaluate(async () => {
    if (!navigator.gpu) return { gpu: false };
    try {
      const a = await navigator.gpu.requestAdapter();
      return { gpu: true, adapter: !!a };
    } catch (e) {
      return { gpu: true, adapter: false, err: String(e) };
    }
  });
  console.log("webgpu", JSON.stringify(gpu));
  if (!gpu.adapter) {
    await browser.close();
    return;
  }

  for (const fix of CASES) {
    await page.goto(`http://127.0.0.1:5180/engine/?model=rocket&fix=${fix}`, { waitUntil: "load" });
    const ok = await page
      .waitForFunction(
        () => {
          const el = document.getElementById("statusLine");
          return el && /就绪|失败/.test(el.textContent || "");
        },
        { timeout: 120000 }
      )
      .then(() => true)
      .catch(() => false);
    const status = await page.evaluate(
      () => document.getElementById("statusLine")?.textContent
    );
    await page.waitForTimeout(1500);
    await page.screenshot({ path: `D:/HBuilderProjects/web4D/verify/rocket-fix-${fix}.png` });
    console.log(`fix=${fix}`, ok, status);
  }
  await browser.close();
})();
