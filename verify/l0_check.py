"""L0 验证：本机浏览器加载官方 4D 示例资产（jensen-2m.tsog），验证时间轴寻址是否真实。

门槛（见 docs/4D资产格式对照与选型-v1.0.md §6 L0）：
  - status=ready 且 pointCount=2000000
  - playable=true、nFrames=121、duration≈5s
  - seek(0) 与 seek(0.5) 画面必须有实质差异（非静止图）
  - seek→下一帧耗时、连续帧率
输出：verify/shots/*.png + verify/l0-result.json
"""
import json
import pathlib
import time

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent
SHOTS = ROOT / "shots"
SHOTS.mkdir(exist_ok=True)
URL = "http://127.0.0.1:8765/verify/l0-check.html"

result = {"url": URL, "ok": False}

with sync_playwright() as p:
    browser = p.chromium.launch(
        args=[
            "--use-gl=angle",
            "--use-angle=swiftshader",
            "--enable-unsafe-swiftshader",
            "--disable-dev-shm-usage",
        ]
    )
    page = browser.new_page(viewport={"width": 960, "height": 600})
    page.goto(URL, wait_until="domcontentloaded")
    page.wait_for_function("window.__ready === true || window.__err !== null", timeout=300_000)
    err = page.evaluate("window.__err")
    if err:
        result["error"] = err
        browser.close()
        (ROOT / "l0-result.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), "utf-8")
        raise SystemExit("player load failed: " + err)

    state = page.evaluate("window.__player.state")
    result["state"] = {
        k: state.get(k)
        for k in (
            "status", "pointCount", "nFrames", "duration", "currentTime",
            "playable", "format", "fps", "sourceCount",
        )
    }

    def seek_and_grab(t, name):
        latency = page.evaluate(
            """(t) => new Promise((res) => {
                const t0 = performance.now();
                window.__player.seek(t);
                requestAnimationFrame(() => requestAnimationFrame(() => res(performance.now() - t0)));
            })""",
            t,
        )
        page.wait_for_timeout(300)
        path = SHOTS / name
        page.locator("#scene").screenshot(path=str(path))
        return latency

    result["seek_ms_t0"] = seek_and_grab(0.0, "seek_0.0.png")
    result["seek_ms_t50"] = seek_and_grab(0.5, "seek_0.5.png")
    result["seek_ms_t100"] = seek_and_grab(1.0, "seek_1.0.png")

    # 回拖：验证可来回寻址，不依赖"顺序播放"
    result["seek_ms_back"] = seek_and_grab(0.1, "seek_0.1_after_1.0.png")
    result["time_after_back"] = page.evaluate("window.__player.state.time")

    # 连播帧率（2 秒窗口，rAF 计数）
    fps = page.evaluate(
        """() => new Promise((res) => {
            window.__player.play();
            let n = 0; const t0 = performance.now();
            const tick = () => { n++; if (performance.now() - t0 < 2000) requestAnimationFrame(tick); else res(n / ((performance.now() - t0) / 1000)); };
            requestAnimationFrame(tick);
        })"""
    )
    result["fps_play"] = round(fps, 1)
    page.evaluate("window.__player.pause()")

    browser.close()

# 像素差异：seek 0 与 0.5 必须不是同一帧
try:
    from PIL import Image, ImageChops

    a = Image.open(SHOTS / "seek_0.0.png").convert("RGB")
    b = Image.open(SHOTS / "seek_0.5.png").convert("RGB")
    diff = ImageChops.difference(a, b)
    bbox = diff.getbbox()
    hist = diff.histogram()
    changed = sum(hist[i] for i in range(len(hist)) if i % 256 != 0)
    result["pixel_diff_bbox"] = bbox
    result["pixel_diff_nonzero_channels"] = changed
    result["frames_differ"] = bbox is not None
except Exception as exc:  # PIL 缺失时不阻断结论
    result["pixel_diff_error"] = repr(exc)

st = result["state"]
result["ok"] = bool(
    st.get("status") == "ready"
    and st.get("pointCount") == 2_000_000
    and st.get("playable") is True
    and result.get("frames_differ") is True
)
(ROOT / "l0-result.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), "utf-8")
print(json.dumps(result, ensure_ascii=False, indent=2))
