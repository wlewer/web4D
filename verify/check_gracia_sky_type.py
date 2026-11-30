"""天空预设 type 红线判据：所有 HDR 天空必须 DOME + projected，
否则 SKYTYPE_INFINITE 会挡住 postrender:World 的 4DGS splats（模型静默消失）。

阴性对照：把任一预设改回 `SKYTYPE_INFINITE` 且删 projected 必须变红。
用法：python verify/check_gracia_sky_type.py
"""
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]
HTML = (ROOT / "runtime/gracia/index.html").read_text(encoding="utf-8")

results: list[tuple[str, bool, str]] = []


def check(name: str, ok: bool, note: str = "") -> None:
    results.append((name, bool(ok), note))


# 提取 SKY_PRESETS 块
m = re.search(r"const SKY_PRESETS = \{(.*?)\n    \};", HTML, re.S)
block = m.group(1) if m else ""
check("K0 SKY_PRESETS 块可解析", bool(block))

# 有 url 的预设逐个校验
hdr_names = re.findall(r"'([^']+)':\s*\{\s*url:\s*'https?://", block)
check("K1 HDR 预设数量≥5", len(hdr_names) >= 5, f"{len(hdr_names)} 个：{hdr_names}")

for name in hdr_names:
    pm = re.search(rf"'{re.escape(name)}':\s*\{{(.*?)\n        \}},", block, re.S)
    body = pm.group(1) if pm else ""
    check(f"K2.{name} 用 DOME", "type: pc.SKYTYPE_DOME" in body)
    check(f"K3.{name} projected:true", "projected: true" in body)
    check(f"K4.{name} 无 INFINITE", "SKYTYPE_INFINITE" not in body)

check("K5 红线注释在位", "SKYTYPE_INFINITE" in HTML
      and "模型完全消失" in HTML)

# --- 阴性对照：把 Sunset 改回 INFINITE 且删 projected，K2/K3 必须红 ---
sunset = re.search(r"'Sunset':\s*\{(.*?)\n        \},", block, re.S).group(1)
fake_block = block.replace(
    "'Sunset': {" + sunset + "\n        },",
    "'Sunset': {" + sunset.replace("type: pc.SKYTYPE_DOME, projected: true,",
                                     "type: pc.SKYTYPE_INFINITE,") + "\n        },", 1)
check("N1 注入 INFINITE → K2/K3 必红",
      fake_block != block
      and "'Sunset': {" in fake_block
      and "type: pc.SKYTYPE_INFINITE" in fake_block
      and "projected: true" not in re.search(r"'Sunset':\s*\{(.*?)\n        \},", fake_block, re.S).group(1))

# 反向：当前真实块不应含 INFINITE 预设（防止 K4 恒绿）
check("N2 当前无 INFINITE 预设", "SKYTYPE_INFINITE" not in block)

failed = [n for n, ok, _ in results if not ok]
print("\n".join(f"{'PASS' if ok else 'FAIL'} {n}" + (f" — {note}" if note else "")
                for n, ok, note in results))
print(f"\ngracia sky type: {len(results) - len(failed)}/{len(results)} "
      + ("ALL PASS" if not failed else f"FAILED: {failed}"))
raise SystemExit(1 if failed else 0)
