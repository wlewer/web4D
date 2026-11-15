// 布局验收探针：展开态 / 折叠态各截图一次，并量取播放器面板尺寸
const { chromium } = require("playwright");

(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });

  await page.goto("http://127.0.0.1:5180/player", { waitUntil: "networkidle" });
  await page.waitForTimeout(1500);

  const measure = async (tag) => {
    const box = await page.evaluate(() => {
      const aside = document.querySelector("aside");
      const panel = document.querySelector("main .glass.flex-1");
      const tabs = document.querySelector("main .glass.rounded-xl");
      const r = (el) => (el ? el.getBoundingClientRect() : null);
      return {
        aside: r(aside),
        panel: r(panel),
        tabs: r(tabs),
        scrollH: document.querySelector("main").scrollHeight,
        clientH: document.querySelector("main").clientHeight,
        hasH1: !!document.querySelector("main h1"),
      };
    });
    console.log(tag, JSON.stringify(box));
    return box;
  };

  await measure("expanded");
  await page.screenshot({ path: "D:/HBuilderProjects/web4D/verify/player-layout-expanded.png" });

  // 折叠侧栏
  await page.click('aside button[title="折叠侧栏"]');
  await page.waitForTimeout(600);
  await measure("collapsed");
  await page.screenshot({ path: "D:/HBuilderProjects/web4D/verify/player-layout-collapsed.png" });

  // 刷新后是否记住折叠状态
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForTimeout(800);
  const persisted = await page.evaluate(() => {
    const a = document.querySelector("aside");
    return { width: a.getBoundingClientRect().width, ls: localStorage.getItem("web4d.sidebar.collapsed") };
  });
  console.log("persisted", JSON.stringify(persisted));

  // 展开回来，切到自研引擎页签看画面是否被挤
  await page.click('aside button[title="展开侧栏"]');
  await page.waitForTimeout(400);
  await page.getByRole("button", { name: "自研 4DGS 引擎" }).click();
  await page.waitForTimeout(2500);
  await measure("gs-mode");
  await page.screenshot({ path: "D:/HBuilderProjects/web4D/verify/player-layout-gs.png" });

  console.log("consoleErrors", JSON.stringify(errors.slice(0, 6)));
  await browser.close();
})();
