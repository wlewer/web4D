#!/usr/bin/env python
"""仓库布局与命名门禁（L1–L7 + 阴性对照）。

锁住 docs/工程规范-目录边界与文件命名-v1.0.md：
  L1 根目录白名单；L2 根目录无产物；L3 verify 根只放脚本/夹具；
  L4 docs 命名 -*vX.Y.md；L5 verify 脚本生命周期前缀；L6 服务 README 契约；
  L7 数据/产物目录必须 gitignore。
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "verify/out/audit/repo-layout-report.json"

ROOT_ALLOWED = {
    ".git", ".gitattributes", ".gitignore", ".venv", ".workbuddy",
    "CODEBUDDY.md", "LICENSE", "README.md", "README-START.txt",
    "backend", "config", "docs", "docker-compose.yml", "engine", "frontend",
    "gpu-worker", "models", "runtime", "scripts", "start-4dgs.bat",
    "tools", "vendors", "verify",
}
VERIFY_DIRS_ALLOWED = {"out", "fixtures", "assets", "shots", "tmp", "__pycache__"}
VERIFY_SCRIPT_EXT = {".py", ".cjs", ".mjs", ".js", ".sh", ".html", ".md"}
ARTIFACT_EXT = {
    ".png", ".jpg", ".jpeg", ".webp", ".gif", ".npz", ".log", ".part",
    ".db", ".bak", ".onnx", ".ply", ".glb", ".splat", ".4dgs", ".mp4", ".webm",
}
DOC_RE = re.compile(r"^.+-(v\d+\.\d+)\.md$")
PREFIX_RE = re.compile(
    r"^(check_|probe|diag|build_|make_|decode_|clip_|export_|merge_|l0_|l0-|poc|"
    r"inventory_|forensics_|extract_|ingest_|select_|render_|verify_|calibrate_|"
    r"diagnose_|analyze_|audit_|gracia_|sim-|wasm_|webgpu-)"
)

results: list[tuple[str, bool, str]] = []


def check(cid: str, name: str, ok: bool, detail: str = "") -> None:
    results.append((cid, ok, detail))
    print(f"{'PASS' if ok else 'FAIL'} {cid} {name}" + (f" :: {detail}" if detail else ""))


def root_ok(root: Path) -> tuple[bool, list[str]]:
    bad = [p.name for p in root.iterdir() if p.name not in ROOT_ALLOWED]
    return not bad, bad


def root_artifacts(root: Path) -> list[str]:
    return [p.name for p in root.iterdir() if p.is_file() and p.suffix.lower() in ARTIFACT_EXT]


def verify_ok(vdir: Path) -> tuple[bool, list[str]]:
    bad: list[str] = []
    for p in vdir.iterdir():
        if p.is_dir():
            if p.name not in VERIFY_DIRS_ALLOWED:
                bad.append(p.name + "/")
            continue
        if p.suffix.lower() in ARTIFACT_EXT or p.suffix.lower() not in VERIFY_SCRIPT_EXT:
            bad.append(p.name)
    return not bad, bad


def verify_names(vdir: Path) -> tuple[bool, list[str]]:
    bad = []
    for p in vdir.iterdir():
        if not p.is_file() or p.suffix not in {".py", ".cjs", ".mjs", ".js"}:
            continue
        if p.name == "run_quality_gates.sh" or p.name == "README.md":
            continue
        if not PREFIX_RE.match(p.name):
            bad.append(p.name)
    return not bad, bad


def docs_names(ddir: Path) -> tuple[bool, list[str]]:
    bad = [p.name for p in ddir.glob("*.md") if not DOC_RE.match(p.name)]
    return not bad, bad


def readme_contract() -> tuple[bool, list[str]]:
    bad = []
    g = ROOT / "gpu-worker/README.md"
    if not g.exists():
        bad.append("gpu-worker/README.md 缺失")
    else:
        t = g.read_text(encoding="utf-8")
        for k in ("默认不启动", "不是测试目录", "4DAnyone"):
            if k not in t:
                bad.append(f"gpu-worker/README 缺「{k}」")
    for rel in ("engine/README.md", "models/README.md", "runtime/README.md", "verify/README.md"):
        if not (ROOT / rel).exists():
            bad.append(rel + " 缺失")
    return not bad, bad


def compose_ports_ok() -> tuple[bool, list[str]]:
    """docker-compose 的宿主端口不得占用 web3D 的 3001/5173/8000。"""
    f = ROOT / "docker-compose.yml"
    if not f.exists():
        return False, ["docker-compose.yml 缺失"]
    bad = []
    for line in f.read_text(encoding="utf-8").splitlines():
        m = re.match(r'\s*-\s*"(\d+):(\d+)"', line)
        if m and m.group(1) in {"3001", "3002", "3003", "5173", "8000"}:
            bad.append(line.strip())
    return not bad, bad


def ignored_ok() -> tuple[bool, list[str]]:
    bad = []
    for rel in ("runtime/4dv", "models/4DGS/sequences", "verify/out", "engine/node_modules", ".venv"):
        r = subprocess.run(["git", "check-ignore", "-q", rel], cwd=ROOT)
        if r.returncode != 0:
            bad.append(rel)
    return not bad, bad


def main() -> int:
    ok, bad = root_ok(ROOT)
    check("L1", "根目录白名单（无游离文件/目录）", ok, f"extra={bad[:6]}")
    arts = root_artifacts(ROOT)
    check("L2", "根目录无截图/日志/模型等产物", not arts, f"artifacts={arts[:6]}")
    ok, bad = verify_ok(ROOT / "verify")
    check("L3", "verify 根只放脚本与 fixtures/out 等约定目录", ok, f"bad={bad[:8]}")
    ok, bad = docs_names(ROOT / "docs")
    check("L4", "docs/*.md 必须 -vX.Y 命名", ok, f"bad={bad[:6]}")
    ok, bad = verify_names(ROOT / "verify")
    check("L5", "verify 脚本必须带生命周期前缀", ok, f"bad={bad[:8]}")
    ok, bad = readme_contract()
    check("L6", "服务/资产 README 契约（gpu-worker 状态必写）", ok, f"bad={bad[:6]}")
    ok, bad = ignored_ok()
    check("L7", "数据/产物目录已 gitignore", ok, f"notIgnored={bad}")
    ok, bad = compose_ports_ok()
    check("L8", "docker-compose 不占用 web3D 端口", ok, f"ports={bad}")

    # 阴性对照：临时注入必须变红，随后删除
    probes = [
        ("N1", ROOT / "__layout_probe__.txt", lambda: not root_ok(ROOT)[0]),
        ("N2", ROOT / "verify/__layout_probe__.npz", lambda: not verify_ok(ROOT / "verify")[0]),
        ("N3", ROOT / "docs/临时笔记.md", lambda: not docs_names(ROOT / "docs")[0]),
        ("N4", ROOT / "verify/mytest.py", lambda: not verify_names(ROOT / "verify")[0]),
    ]
    for cid, path, fn in probes:
        try:
            path.write_text("probe", encoding="utf-8")
            check(cid, f"阴性对照：注入 {path.relative_to(ROOT)} 必红", fn())
        finally:
            if path.exists():
                path.unlink()

    passed = sum(1 for _, ok, _ in results if ok)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps({
        "passed": passed,
        "total": len(results),
        "results": [{"id": i, "ok": o, "detail": d} for i, o, d in results],
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\n{passed}/{len(results)} -> {OUT.relative_to(ROOT)}")
    return 0 if passed == len(results) else 1


if __name__ == "__main__":
    raise SystemExit(main())
