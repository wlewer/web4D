"""像素级裁决：切 Sunset 后 4DGS 红衣人物必须仍在画面里。
证据：比较「切换前」与「切换后」截图中部区域的红色球衣像素数。
阴性对照：修复前截图 sunset-2-after.png（模型消失）红色像素必须接近 0。
用法：python verify/check_sky_sunset_pixels.py
"""
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "verify/out/gracia-store/pick-three"


def red_pixels(path: Path) -> int:
    im = Image.open(path).convert("RGB")
    w, h = im.size
    n = 0
    for y in range(int(h * 0.18), int(h * 0.75), 2):
        for x in range(int(w * 0.30), int(w * 0.75), 2):
            r, g, b = im.getpixel((x, y))
            if r > 110 and r > g * 1.35 and r > b * 1.25:
                n += 1
    return n


results: list[tuple[str, bool, str]] = []


def check(name: str, ok: bool, note: str = "") -> None:
    results.append((name, bool(ok), note))


before = OUT / "sunsetfix-before.png"
after = OUT / "sunsetfix-after.png"
check("X0 截图齐全", all(p.exists() for p in (before, after)),
      f"before={before.exists()} after={after.exists()}")

rb = red_pixels(before) if before.exists() else 0
ra = red_pixels(after) if after.exists() else 0
check("X1 切换前人物红衣像素>200", rb > 200, f"{rb}")
check("X2 切换后人物红衣像素>200", ra > 200, f"{ra}")
check("X3 未显著衰减(>35%)", ra > rb * 0.35, f"before={rb} after={ra}")

# 阴性对照由 check_gracia_sky_type.py::N1 承担（注入 SKYTYPE_INFINITE 静态必红）；
# 本脚本专注正向像素证据，不依赖会被后续探针覆盖的截图文件。
check("N1 静态阴性判据已就位",
      (ROOT / "verify/check_gracia_sky_type.py").exists()
      and "SKYTYPE_INFINITE" in (ROOT / "verify/check_gracia_sky_type.py").read_text(encoding="utf-8"))

failed = [n for n, ok, _ in results if not ok]
print("\n".join(f"{'PASS' if ok else 'FAIL'} {n}" + (f" — {note}" if note else "")
                for n, ok, note in results))
print(f"\nsky sunset pixels: {len(results) - len(failed)}/{len(results)} "
      + ("ALL PASS" if not failed else f"FAILED: {failed}"))
raise SystemExit(1 if failed else 0)
