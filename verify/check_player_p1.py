"""S2 / P1 性能三件套的静态判据：每条都写明「改回旧写法必须变红」。
运行：.venv/Scripts/python.exe verify/check_player_p1.py

与 verify/probe_p1_perf.cjs 的运行时判据互补：
  - 静态断言锁死源码不变量（重构时第一时间报警）
  - 运行时探针锁死行为（uiCommits、uploads、cachePeak、首屏请求）
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "frontend/src/pages/Player.tsx"
OUT = ROOT / "verify/out/audit/p1-static-report.json"


def main() -> int:
    s = SRC.read_text(encoding="utf-8")

    checks = [
        # ---- P1-1 UI 提交与渲染帧解耦 ----
        ("P1-1", "双轴读数统一走 publishUi（10Hz 门）",
         lambda x: "publishUi(now, timeSec, normalizedView, forceUi);" in x
                   and "const UI_INTERVAL_MS = 100;" in x,
         "改回各分支裸调 setTime(timeSec) 必须变红"),
        ("P1-1", "渲染循环内不存在每帧裸 setTime",
         lambda x: "setTime(timeSec);" not in x,
         "恢复任意一处每帧 setTime 必须变红"),
        ("P1-1", "seek 强制立即回写滑杆，不被节流延迟",
         lambda x: "forceUi = true;" in x and "publishUi" in x,
         "删掉 forceUi 会让拖动时间轴读数滞后 100ms，必须变红"),
        ("P1-1", "UI 提交可计数且带旧写法开关",
         lambda x: "stats.uiCommits++;" in x and "dbg.forceUiEveryFrame" in x,
         "去掉计数或开关，运行时阴性对照无法判定，必须变红"),
        # ---- P1-2 静止帧跳过纹理上传 ----
        ("P1-2", "绘制前有 dirty 标志，帧矩阵可置 false",
         lambda x: "let dirty = true;" in x and "dirty = false;" in x,
         "删掉 dirty，静止帧仍会重绘，必须变红"),
        ("P1-2", "drawKey 覆盖尺寸/视角/时间/就绪位/回退帧",
         lambda x: all(k in x for k in [
             "viewAlpha.toFixed(4)", "ta.toFixed(4)",
             'quad.map((i) => (ready(i) ? "1" : "0")).join("")',
             'fbA?.getAttribute("src")', "DW,", "DH,",
         ]),
         "删任一维度会让像素变化被误判为静止帧，必须变红"),
        ("P1-2/P1-4", "视角权重必须同时进 drawKey 与实际绘制",
         lambda x: "const viewAlpha = dbg.forceLinearViewWeight" in x
                   and "ctx.globalAlpha = viewAlpha;" in x
                   and "viewAlpha.toFixed(4)" in x,
         "只改 globalAlpha 不进 drawKey 会被 P1-2 判定为静止帧而跳过重绘，必须变红"),
        ("P1-2", "只有 dirty 时才上传纹理并 render",
         lambda x: "if (dirty) {" in x and "stats.uploads++;" in x
                   and "stats.skips++;" in x,
         "改回无条件 tex.needsUpdate=true 必须变红"),
        ("P1-2", "forceRedrawEveryFrame 阴性对照开关存在",
         lambda x: "dbg.forceRedrawEveryFrame" in x,
         "去掉开关，运行时 uploads 阴性对照无法判定，必须变红"),
        # ---- P1-3 时间窗 LRU ----
        ("P1-3", "48 张驻留上限与单帧补请求上限存在",
         lambda x: "const FRAME_CACHE_MAX = 48;" in x
                   and "const FRAME_PREFETCH_PER_TICK = 8;" in x,
         "放宽到 240 或去掉限流，内存判据必须变红"),
        ("P1-3", "旧的 240 张一次性全预载写法已移除",
         lambda x: "img.src = base + m.index![v][t];" not in x
                   and "img.decoding = \"async\";" in x,
         "恢复 loadGenerated 里直接设 src 必须变红"),
        ("P1-3", "每帧按时间窗补请求 / 驱逐",
         lambda x: "ensureFrameWindow(ti0, vi0, vi1, now);" in x
                   and "startFrameLoad(v, t, imgs, urls)" in x
                   and "loaded.delete(key);" in x
                   and "old.removeAttribute(\"src\");" in x,
         "去掉窗口或驱逐，cachePeak 会涨到 240，必须变红"),
        ("P1-3", "驱逐复用 Image 对象，不制造游离对象",
         lambda x: "imgs[v][t] = fresh;" not in x and "const fresh = new Image()" not in x,
         "改回每次驱逐 new Image()，image_objects 会从 240 涨到数百，必须变红"),
        ("P1-3", "首屏预热 + 全量预载阴性对照开关",
         lambda x: "Math.min(2, timeSteps)" in x and "forceFullPreload" in x,
         "删掉预热会首屏黑；删掉开关无法做阴性对照，必须变红"),
        ("P1-3", "懒加载缺帧有同视角回退且回退帧进 drawKey",
         lambda x: "const findFallback = (v: number)" in x
                   and "else if (ready(fb)) blitCover" in x
                   and "fbB?.getAttribute(\"src\")" in x,
         "去掉回退会瞬时黑屏；回退帧不进 key 会停在旧画面，必须变红"),
        # ---- P1-5 可观测性与错误边界（本轮落地部分）----
        ("P1-5", "逐帧计数暴露给探针",
         lambda x: "w.__web4dStats = stats;" in x
                   and all(k in x for k in ["uiCommits", "uploads", "imgEvictions", "cachePeak"]),
         "删掉计数，性能回归无法量化，必须变红"),
        ("P1-5", "断帧有可见降级而不是静默黑屏",
         lambda x: "img.onerror = () => {" in x and "素材帧加载失败" in x
                   and "{loadErr &&" in x,
         "去掉 onerror 提示，断一帧资源时静默黑屏，必须变红"),
        ("P1-5", "懒加载 Image 清理不再误写 src=\"\"",
         lambda x: 'if (img.getAttribute("src")) img.src = "data:,";' in x
                   and x.count('if (img.getAttribute("src"))') >= 2,
         "改回全量 img.src=\"\" 会给未加载的 Image 触发文档请求，必须变红"),
    ]

    rows = []
    for tag, name, fn, negative in checks:
        try:
            ok = bool(fn(s))
        except Exception as e:  # noqa: BLE001
            ok, name = False, f"{name} (异常 {e})"
        rows.append({"tag": tag, "check": name, "pass": ok, "negative_control": negative})

    passed = sum(r["pass"] for r in rows)
    report = {"source": SRC.as_posix(), "passed": passed, "total": len(rows), "checks": rows}
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    for r in rows:
        print(f"[{'PASS' if r['pass'] else 'FAIL'}] {r['tag']} {r['check']}")
    print(f"\n{passed}/{len(rows)} PASS；阴性对照要求见 {OUT.as_posix()}")
    return 0 if passed == len(rows) else 1


if __name__ == "__main__":
    sys.exit(main())
