"""P0 修复的静态判据：每条都写明「改回旧写法必须变红」。
运行：.venv/Scripts/python.exe verify/check_player_p0.py
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "frontend/src/pages/Player.tsx"
OUT = ROOT / "verify/out/audit/p0-static-report.json"


def main() -> int:
    s = SRC.read_text(encoding="utf-8")

    checks = [
        ("P0-1", "旧的 4 帧 drawAt / a00..a11 已移除",
         lambda x: "const drawAt" not in x and "const a00" not in x,
         "改回 clearRect + 4 次 globalAlpha 必须变红"),
        # S2 后 timeBlend 增加第三个参数 fb（LRU 回退帧），判据改前缀匹配，
        # 仍锁死「两路离屏缓冲各自求值」这一不变量，强度不降。
        ("P0-1", "两段式 timeBlend 对 offA/offB 分别求值",
         lambda x: "timeBlend(ctxA, vi0," in x and "timeBlend(ctxB, vi1," in x,
         "删掉任一缓冲必须变红"),
        ("P0-1", "时间混合先铺不透明底再按 ta 叠加",
         lambda x: "i0!.naturalHeight, 1)" in x and "i1!.naturalHeight, ta)" in x,
         "去掉不透明底（直接 4 帧 alpha）必须变红"),
        ("P0-1", "视角轴用不透明 offA + alpha offB",
         lambda x: "ctx.drawImage(offA, 0, 0)" in x and "ctx.globalAlpha = alpha;" in x,
         "改回逐帧 globalAlpha 必须变红"),
        ("P0-2", "惯性用 1-exp(-k*dt) 且钳制 dt",
         lambda x: "1 - Math.exp(-8 * Math.min(dt, 0.1))" in x,
         "改回 viewC += diff*0.12 必须变红"),
        ("P0-2", "旧固定系数 0.12 不存在",
         lambda x: "+= diff * 0.12" not in x,
         "出现旧系数必须变红"),
        # P1-1 把 setTime/setView 收敛到 publishUi，判据随之改成检查统一 10Hz 门，
        # 若恢复任何一处「每帧裸 setState」，运行时 uiCommits/frame 探针仍会变红。
        ("P0-2", "双轴读数统一 10Hz 节流（publishUi）",
         lambda x: "UI_INTERVAL_MS = 100" in x
                   and "now - lastViewUiAt >= UI_INTERVAL_MS" in x
                   and "now - lastTimeUiAt >= UI_INTERVAL_MS" in x
                   and "setView(v)" in x and "setTime(t)" in x,
         "删掉节流门（每帧 setState）必须变红"),
        ("P0-3", "mousedown/touchstart 绑在 mount",
         lambda x: 'mount.addEventListener("mousedown", onDown)' in x
                   and 'mount.addEventListener("touchstart", onTouchStart' in x,
         "改回 window 级起始监听，合成 window 事件探针必须变红"),
        ("P0-3", "window 上不再有起始监听",
         lambda x: 'window.addEventListener("mousedown", onDown)' not in x
                   and 'window.removeEventListener("mousedown", onDown)' not in x,
         "恢复 window 监听必须变红"),
        ("P0-3", "blur 兜底防 dragging 卡死",
         lambda x: 'window.addEventListener("blur", up)' in x,
         "删掉兜底必须变红"),
        ("P0-3", "拖拽灵敏度以画布宽为基准",
         lambda x: "Math.max(1, mount.clientWidth) * 0.5" in x
                   and "window.innerWidth * 0.5" not in x,
         "改回 window.innerWidth 必须变红"),
        ("P0-4", "视角轴滑杆对所有内部渲染源开放",
         lambda x: 'aria-label="4DGS 视角轴"' in x
                   and 'GS_ENABLED && activeMode === "gs" && (\n              <>' not in x,
         "把条件改回仅 gs，E2E 探针 slider_present 必须变红"),
        ("P0-4", "滑杆 seek 仍接 viewSeekRef",
         lambda x: "viewSeekRef.current = next;" in x,
         "断掉 seek 必须变红"),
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
