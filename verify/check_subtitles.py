#!/usr/bin/env python
"""双语字幕静态门禁：schema/时间轴/双语完整性 + 两端接线 + 阴性对照。"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SUBS = ROOT / "frontend/public/subtitles"
REQUIRED = [
    "gracia-doctor", "gracia-cycling", "gracia-singer", "gracia-fashion",
    "4dv-timtalk", "4dv-timtalkt1", "4dv-wedding", "4dv-rocket",
    "4dv-jazz", "4dv-newjazz", "4dv-dancecolor",
]
results: list[tuple[str, bool, str]] = []


def check(cid: str, name: str, ok: bool, detail: str = "") -> None:
    results.append((cid, ok, detail))
    print(f"{'PASS' if ok else 'FAIL'} {cid} {name}" + (f" :: {detail}" if detail else ""))


def validate(d: dict) -> list[str]:
    bad: list[str] = []
    cues = d.get("cues")
    if d.get("schema") != 1:
        bad.append("schema!=1")
    if not isinstance(cues, list) or not cues:
        return bad + ["cues 空"]
    prev = -1.0
    for i, c in enumerate(cues):
        s, e = c.get("start"), c.get("end")
        if not isinstance(s, (int, float)) or not isinstance(e, (int, float)):
            bad.append(f"cue{i} 时间非数"); continue
        if s < 0 or e <= s:
            bad.append(f"cue{i} 时间非法 {s}-{e}")
        if s < prev - 1e-6:
            bad.append(f"cue{i} 未按时间排序/重叠")
        prev = e
        if c.get("music"):
            continue
        if not (c.get("zh") or "").strip() or not (c.get("en") or "").strip():
            bad.append(f"cue{i} 缺中文或英文")
    return bad


def main() -> int:
    missing = [k for k in REQUIRED if not (SUBS / f"{k}.zh-en.json").exists()]
    check("S1", "必需字幕文件齐全", not missing, f"missing={missing}")

    bad: list[str] = []
    cues_total = 0
    for f in sorted(SUBS.glob("*.zh-en.json")):
        try:
            d = json.loads(f.read_text(encoding="utf-8"))
        except Exception as e:  # noqa: BLE001
            bad.append(f"{f.name}: JSON 解析失败 {e}"); continue
        errs = validate(d)
        cues_total += len(d.get("cues") or [])
        bad += [f"{f.name}: {x}" for x in errs]
    check("S2", "schema/时间有序/非音乐 cue 中英双语齐全", not bad, f"cues={cues_total} bad={bad[:4]}")

    eng = (ROOT / "engine/src/ui/subtitles.ts").read_text(encoding="utf-8")
    boot = (ROOT / "engine/src/web4d-boot.ts").read_text(encoding="utf-8")
    gracia = (ROOT / "runtime/gracia/index.html").read_text(encoding="utf-8")
    entry = (ROOT / "frontend/vite/single-entry.ts").read_text(encoding="utf-8")
    wiring = [
        ("engine overlay", "requestAnimationFrame" in eng and "currentTime" not in eng),
        ("engine boot import", "SubtitleOverlay" in boot and "subs:" in boot),
        ("gracia overlay", "tickSubs" in gracia and "DEMO_SUBS" in gracia),
        ("gracia alias", 'startsWith("/subtitles/")' in entry and 'ctx.mounts.gracia' in entry),
    ]
    check("S3", "引擎/Gracia 接线与 /gracia/subtitles 别名", all(ok for _, ok in wiring),
          f"{[n for n, ok in wiring if not ok] or 'ok'}")

    # 阴性对照：打乱顺序 / 删英文 / schema 错，validate 必须报错
    sample = json.loads((SUBS / "gracia-doctor.zh-en.json").read_text(encoding="utf-8"))
    rose = json.loads(json.dumps(sample)); rose["cues"][1]["start"] = -1
    noen = json.loads(json.dumps(sample)); noen["cues"][0]["en"] = ""
    bad_schema = json.loads(json.dumps(sample)); bad_schema["schema"] = 99
    check("N1", "阴性对照：负时间/缺英文/schema 错必须变红",
          bool(validate(rose)) and bool(validate(noen)) and bool(validate(bad_schema)) and not validate(sample),
          "inject=3 rejected")

    passed = sum(1 for _, ok, _ in results if ok)
    print(f"\n{passed}/{len(results)}")
    return 0 if passed == len(results) else 1


if __name__ == "__main__":
    sys.exit(main())
