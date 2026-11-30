#!/usr/bin/env python
"""磁盘占用与资产使用台账（只读盘点，不删文件）。

输出：
  1) 顶层目录体积
  2) models/4DGS 与 runtime 细分
  3) 4DV 清单未引用的 PLY 目录（低清备选/旧版本）
  4) Gracia mint 清单中缺文件（待下载）与残留 .part
  5) >200MB 大文件

用法：python tools/audit_disk_usage.py [--root .]
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path

MB = 1048576


def _is_link_dir(p: str) -> bool:
    """Windows Junction 不参与统计（engine/public/models → models 会重复计 12G）。"""
    try:
        if os.path.islink(p):
            return True
        return bool(getattr(os.path, "isjunction", lambda _: False)(p))
    except OSError:
        return True


def du(p: Path) -> int:
    if p.is_file():
        return p.stat().st_size
    n = 0
    for r, dirs, fs in os.walk(p):
        dirs[:] = [d for d in dirs if not _is_link_dir(os.path.join(r, d))]
        for f in fs:
            try:
                n += os.path.getsize(os.path.join(r, f))
            except OSError:
                pass
    return n


def human(n: int) -> str:
    return f"{n / 1073741824:.1f}G" if n >= 1073741824 else f"{n / MB:.0f}M"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", default=".")
    a = ap.parse_args()
    root = Path(a.root).resolve()

    print(f"== 项目 {root} ==")
    total = 0
    for p in sorted(root.iterdir(), key=lambda x: -du(x) if x.is_dir() else -x.stat().st_size):
        if p.name in (".git",):
            continue
        s = du(p)
        total += s
        print(f"  {human(s):>7}  {p.name}")
    print(f"  {human(total):>7}  合计")

    print("\n== models / runtime 细分 ==")
    for rel in ("models/4DGS", "models/3DGS", "runtime/4dv", "runtime/gracia", "verify/out"):
        p = root / rel
        if not p.exists():
            continue
        print(f"  [{rel}] {human(du(p))}")
        for c in sorted(p.iterdir(), key=lambda x: -du(x)):
            if c.is_dir() or c.suffix in (".mint", ".onnx", ".npz", ".json"):
                print(f"    {human(du(c)):>7}  {c.name}")

    # 4DV：清单引用的 PLY vs 未引用
    mf = root / "runtime/4dv/api/v1/viewer-4dv.json"
    if mf.exists():
        data = json.loads(mf.read_text(encoding="utf-8"))["data"]["items"]
        refs: set[str] = set()
        for it in data:
            base = root / "runtime/4dv/4dgs"
            case = it.get("config_name", "")
            for key in ("highPlyPath", "lowPlyPath", "plyPath", "lowVRPlyPath"):
                for raw in str(it.get(key) or "").split(","):
                    raw = raw.strip()
                    if not raw:
                        continue
                    if raw.startswith("/"):
                        refs.add(str((root / "runtime/4dv" / raw.lstrip("/")).resolve()).lower())
                    else:
                        # 相对路径：timtalk_t1 等案例把文件放在 demo/<case>/
                        refs.add(str((base / "demo" / case / raw).resolve()).lower())
        unused: dict[str, int] = {}
        for dirpath, dirs, files in os.walk(root / "runtime/4dv/4dgs"):
            dirs[:] = [d for d in dirs if not _is_link_dir(os.path.join(dirpath, d))]
            for f in files:
                if not f.endswith(".ply"):
                    continue
                fp = Path(dirpath) / f
                if str(fp.resolve()).lower() in refs:
                    continue
                key = str(fp.parent.relative_to(root))
                unused[key] = unused.get(key, 0) + fp.stat().st_size
        if unused:
            print("\n== 4DV 清单未引用的 PLY 目录（可隔离）==")
            for k, v in sorted(unused.items(), key=lambda x: -x[1]):
                print(f"  {human(v):>7}  {k}")
        else:
            print("\n== 4DV 清单未引用 PLY：无 ==")

    # Gracia mint 缺文件
    mints = root / "runtime/gracia/mint-assets.json"
    if mints.exists():
        rows = json.loads(mints.read_text(encoding="utf-8"))
        miss = [(x["id"], x.get("bytes", 0)) for x in rows if not (root / "runtime/gracia" / x["file"]).exists()]
        print(f"\n== Gracia mint：登记 {len(rows)}，缺文件 {len(miss)} ==")
        for i, b in miss:
            print(f"  {b / 1073741824:5.1f}G  {i}（若下载将新增）")

    parts = [p for p in root.rglob("*.part") if ".git" not in p.parts and "node_modules" not in p.parts]
    print(f"\n== 未完成下载 .part：{len(parts)} ==")
    for p in parts[:10]:
        print(f"  {human(p.stat().st_size):>7}  {p.relative_to(root)}")

    print("\n== >200MB 大文件 ==")
    big = []
    for base in ("models", "runtime", "verify"):
        for r, dirs, fs in os.walk(root / base):
            dirs[:] = [d for d in dirs if not _is_link_dir(os.path.join(r, d))]
            for f in fs:
                p = Path(r) / f
                try:
                    s = p.stat().st_size
                except OSError:
                    continue
                if s > 200 * MB:
                    big.append((s, p))
    for s, p in sorted(big, reverse=True)[:20]:
        print(f"  {s / MB:6.0f}MB  {p.relative_to(root)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
