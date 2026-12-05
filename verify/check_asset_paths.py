#!/usr/bin/env python
"""资产路径验收：配置、sentinel、旧路径兼容链接与关键 HTTP 入口。

用法：
  python verify/check_asset_paths.py           # 只查文件系统
  python verify/check_asset_paths.py --http    # 再查 5180 的真实入口
"""
from __future__ import annotations

import argparse
import json
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
from app.core.asset_paths import ASSET_PATHS  # noqa: E402

_LEGACY = {
    "dv": ROOT / "runtime" / "4dv",
    "gracia": ROOT / "runtime" / "gracia",
    "submissions": ROOT / "runtime" / "submissions",
}

fails: list[str] = []
warns: list[str] = []


def need(label: str, path: Path, kind: str) -> None:
    ok = path.is_dir() if kind == "dir" else path.is_file()
    print(("PASS " if ok else "FAIL ") + f"{label}: {path}")
    if not ok:
        fails.append(f"{label} 缺失：{path}")


def http(url: str, label: str) -> None:
    try:
        with urllib.request.urlopen(url, timeout=10) as r:
            ok = r.status == 200
    except Exception as e:  # noqa: BLE001
        ok = False
        print(f"FAIL {label}: {url} -> {e}")
    else:
        print(("PASS " if ok else "FAIL ") + f"{label}: {url}")
    if not ok:
        fails.append(f"HTTP {label}: {url}")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--http", action="store_true")
    args = ap.parse_args()

    print("== 配置路径 ==")
    for k, v in ASSET_PATHS.items():
        print(f"  {k:14s} {v}")

    need("models/4DGS", ASSET_PATHS["models"] / "4DGS", "dir")
    need("models/sequences", ASSET_PATHS["models"] / "4DGS" / "sequences", "dir")
    need("dv viewer manifest", ASSET_PATHS["dv"] / "api" / "v1" / "viewer-4dv.json", "file")
    need("dv serve.cjs", ASSET_PATHS["dv"] / "serve.cjs", "file")
    need("dv assets", ASSET_PATHS["dv"] / "4dgs", "dir")
    need("gracia index", ASSET_PATHS["gracia"] / "index.html", "file")
    need("gracia manifest", ASSET_PATHS["gracia"] / "mint-assets.json", "file")
    need("gracia stream", ASSET_PATHS["gracia"] / "stream", "dir")
    need("gracia mint", ASSET_PATHS["gracia"] / "mint", "dir")
    need("public", ASSET_PATHS["public"], "dir")

    idx = ASSET_PATHS["submissions"] / "index.json"
    if idx.is_file():
        print(f"PASS 提交索引: {idx}")
    else:
        warns.append(f"提交索引不存在（首次运行会初始化）：{idx}")
        print(f"WARN 提交索引: {idx}")

    vis = ASSET_PATHS["wallVisibility"]
    if vis.is_file():
        print(f"PASS 墙显隐: {vis}")
    else:
        warns.append(f"墙显隐文件不存在（会按全部显示）：{vis}")
        print(f"WARN 墙显隐: {vis}")

    if not (ASSET_PATHS["previews"]).is_dir():
        warns.append(f"previews 目录不存在（可再生成）：{ASSET_PATHS['previews']}")

    print("== 旧路径兼容 ==")
    for key, old in _LEGACY.items():
        target = ASSET_PATHS[key]
        if old.resolve() == target.resolve() and old.exists():
            # old 是链接（resolve 到 target）或本身就是 target
            if old.absolute() != target.absolute():
                print(f"PASS {key}: {old} -> {target}")
            else:
                print(f"PASS {key}: 直接位于 {target}")
        elif old.exists():
            print(f"WARN {key}: 旧路径存在但未指向 {target}")
            warns.append(f"{key} 旧路径未指向新根：{old} -> {old.resolve()}")
        else:
            print(f"FAIL {key}: 旧路径缺失且无链接：{old}")
            fails.append(f"{key} 旧路径兼容缺失：{old}")

    if args.http:
        print("== HTTP 入口 ==")
        http("http://127.0.0.1:5180/dv/api/v1/viewer-4dv.json", "dv manifest")
        http("http://127.0.0.1:5180/gracia/mint-assets.json", "gracia manifest")
        http("http://127.0.0.1:5180/api/v1/asset-catalog", "asset catalog")
        http("http://127.0.0.1:5180/api/v1/asset-visibility", "visibility")
        http("http://127.0.0.1:5180/previews/dv-cat.webp", "preview sample")
        # 从真实 catalog 取第一个 /engine/models 海报，避免硬编码某个样例
        try:
            with urllib.request.urlopen("http://127.0.0.1:5180/api/v1/asset-catalog", timeout=10) as r:
                cat = json.loads(r.read().decode("utf-8"))
            poster = next((x.get("poster") for x in cat.get("items", [])
                           if str(x.get("poster", "")).startswith("/engine/models/")), "")
            if poster:
                http("http://127.0.0.1:5180" + poster, "engine model asset")
            else:
                print("WARN 没有 /engine/models 海报可抽查")
        except Exception as e:  # noqa: BLE001
            fails.append(f"catalog 抽查失败：{e}")
            print(f"FAIL catalog 抽查: {e}")

    print()
    for w in warns:
        print("WARN", w)
    if fails:
        print(f"FAILED ({len(fails)}):")
        for f in fails:
            print(" -", f)
        return 1
    print("PASS")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
