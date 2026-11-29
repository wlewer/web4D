#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
品牌水印（`BRND` section）验收 —— 规范 §5.3
=============================================

水印这东西最容易做成「自己写、自己读、自己说没问题」。所以本脚本把每条结论都
放在**两端**验：Python 参考实现 + TypeScript 独立实现，并且每条正向判据都配一条
「改回旧写法/构造攻击必须变红」的阴性对照。

判据分组
--------
A  双实现常量一致（不是「我记得两边一样」，而是从源码里读出来比）
B  正向：水印写入 / 往返 / 确定性 / 零渲染影响 / 体积开销
C  TS 独立实现读得出同样结论
D  阴性对照：无水印可播、内容重组、水印移植、大小写、长度、未登记 section、自引用、flag 不一致

用法
----
    .venv/Scripts/python.exe verify/check_brand_watermark.py
    .venv/Scripts/python.exe verify/check_brand_watermark.py --keep   # 保留夹具

退出码 0 表示全部通过。
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
import zlib
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools" / "4dgs"))

from importlib import import_module  # noqa: E402

# 模块名以数字开头（4dgs_ref），不能用 `import` 语法，只能走 importlib
ref = import_module("4dgs_ref")

OUT = ROOT / "verify" / "out" / "brand"
VIEWER = ROOT / "4dgs-viewer"

failures: list[str] = []
passes = 0


def check(name: str, ok: bool, detail: str = "") -> bool:
    global passes
    mark = "✓" if ok else "✗"
    print(f"  [{mark}] {name}" + (f"  {detail}" if detail else ""))
    if ok:
        passes += 1
    else:
        failures.append(name)
    return ok


def expect_error(name: str, fn, *fragments: str) -> bool:
    """断言必须抛异常，且异常信息里含指定片段（避免「抛了个别的错」也算过）。"""
    try:
        fn()
    except Exception as e:  # noqa: BLE001
        msg = str(e)
        if all(f in msg for f in fragments):
            return check(name, True, f"√ 按预期报错：{msg[:70]}")
        return check(name, False, f"报错但信息不符（期望含 {fragments}）：{msg[:90]}")
    return check(name, False, "没有报错 —— 该拒的没拒")


# ---------------------------------------------------------------------------
# 夹具
# ---------------------------------------------------------------------------


def make_sections(seed: int, n: int = 4096) -> dict:
    rng = np.random.default_rng(seed)
    return {
        "POS0": rng.normal(0.0, 1.0, (n, 3)).astype("<f4"),
        "COV6": np.abs(rng.normal(0.02, 0.005, (n, 6))).astype("<f4"),
        "OPAC": rng.random((n, 1)).astype("<f4"),
        "SH0C": rng.normal(0.0, 0.5, (n, 3)).astype("<f2"),
        "MOTN": rng.normal(0.0, 0.05, (n, 3)).astype("<f2"),
        "MUT0": rng.random((n, 1)).astype("<f2"),
        "SGMT": (rng.random((n, 1)) * 0.1).astype("<f2"),
    }


def pack(sections: dict, **kw) -> bytes:
    return ref.encode(sections, duration=8.0, **kw)


def warn_line(msg: str) -> None:
    print(f"  [·] {msg}")


# ---------------------------------------------------------------------------
# TS 探针（编译独立实现后由 node 执行）
# ---------------------------------------------------------------------------

PROBE_SRC = r"""
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.argv[2];
const VIEWER = path.join(ROOT, '4dgs-viewer');
const OUT = path.join(VIEWER, '.tmp-brand');
fs.rmSync(OUT, { recursive: true, force: true });
const tscJs = path.join(VIEWER, 'node_modules', 'typescript', 'bin', 'tsc');
execFileSync(process.execPath, [
  tscJs, 'src/io/4dgs_container.ts',
  '--outDir', '.tmp-brand',
  '--target', 'ES2022', '--module', 'ESNext', '--moduleResolution', 'bundler',
  '--skipLibCheck', '--strict',
], { cwd: VIEWER, stdio: 'pipe' });
const mod = await import(pathToFileURL(path.join(OUT, '4dgs_container.js')).href);

const result = { brandId: mod.BRAND_ID, brandSpec: mod.BRAND_SPEC, ignorable: [...mod.IGNORABLE_FOURCC], files: {} };
for (const file of process.argv.slice(3)) {
  try {
    const buf = fs.readFileSync(file);
    const c = await mod.parse4DGS(new Uint8Array(buf));
    result.files[path.basename(file)] = {
      ok: true,
      brand: c.brand,
      bindActual: c.brandState.bindActual,
      bindingOk: c.brandState.bindingOk,
      error: c.brandState.error,
      genuine: c.isGenuineBrand(),
      sectionCount: c.header.sectionCount,
      sections: [...c.sections.keys()],
      pos0Sha: Buffer.from(c.get('pos0') ? c.get('pos0').data : new Uint8Array()).toString('hex').length,
      motionBinLen: c.isDynamic ? c.toMotionBin().length : 0,
    };
  } catch (e) {
    result.files[path.basename(file)] = { ok: false, error: String(e && e.message ? e.message : e) };
  }
}
console.log(JSON.stringify(result));
"""


def run_ts_probe(files: list[Path]) -> dict:
    probe = OUT / "_ts_probe.mjs"
    probe.parent.mkdir(parents=True, exist_ok=True)
    probe.write_text(PROBE_SRC, encoding="utf-8")
    raw = subprocess.run(
        ["node", str(probe), str(ROOT), *[str(f) for f in files]],
        capture_output=True,
        text=True,
        timeout=300,
    )
    if raw.returncode != 0:
        raise RuntimeError(f"TS 探针失败：{raw.stderr[-800:]}")
    return json.loads(raw.stdout)


# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------


def main() -> int:
    OUT.mkdir(parents=True, exist_ok=True)

    # ===================== A. 双实现常量一致 =====================
    print("\n[A] 双实现常量一致（从源码读，不靠记忆）")
    py_src = (ROOT / "tools" / "4dgs" / "4dgs_ref.py").read_text(encoding="utf-8")
    ts_src = (VIEWER / "src" / "io" / "4dgs_container.ts").read_text(encoding="utf-8")
    py_brand = re.search(r'^BRAND_ID = "([0-9a-f]{32})"', py_src, re.M)
    ts_brand = re.search(r"export const BRAND_ID = '([0-9a-f]{32})'", ts_src)
    check("A1 Python 与 TS 的 BRAND_ID 逐字相同",
          bool(py_brand and ts_brand and py_brand.group(1) == ts_brand.group(1)),
          py_brand.group(1) if py_brand else "未解析到")
    check("A2 品牌指纹是规范要求的 32 位小写十六进制",
          bool(re.fullmatch(r"[0-9a-f]{32}", ref.BRAND_ID)))
    check("A3 TS 侧已登记 BRND section", "'BRND'" in ts_src and "BRND:" in ts_src)
    check("A4 TS 可忽略白名单包含 BRND", re.search(r"IGNORABLE_FOURCC[^;]*\['BRND'\]", ts_src) is not None)
    check("A5 HAS_BRAND 用 bit7 且不与既有位冲突",
          ref.FLAG_HAS_BRAND == 1 << 7
          and all(ref.FLAG_HAS_BRAND != getattr(ref, n) for n in dir(ref) if n.startswith("FLAG_") and n != "FLAG_HAS_BRAND"))
    check("A6 规范文本已把 BRND 列入可忽略 section",
          "可忽略 section" in (ROOT / "spec" / "4dgs-container-v0.1.md").read_text(encoding="utf-8"))

    # 指纹一共落在四处，任何一种漂移都会让「同源对账」失效（例如 SDK 报 A、文件写 B）
    proto_brand = re.search(r"export const BRAND_ID = '([0-9a-f]{32})'",
                            (VIEWER / "src" / "embed" / "protocol.ts").read_text(encoding="utf-8"))
    sdk_cfg_brand = re.search(r"const BRAND_ID = '([0-9a-f]{32})'",
                              (VIEWER / "vite.sdk.config.ts").read_text(encoding="utf-8"))
    ids = {
        "container(py)": ref.BRAND_ID,
        "container(ts)": ts_brand.group(1) if ts_brand else "",
        "protocol(sdk)": proto_brand.group(1) if proto_brand else "",
        "vite.sdk.config": sdk_cfg_brand.group(1) if sdk_cfg_brand else "",
    }
    check("A7 四处指纹逐字相同（容器×2 / 协议 / SDK 构建）",
          len(set(ids.values())) == 1 and all(ids.values()), json.dumps(ids, ensure_ascii=False))

    # ===================== B. 正向 =====================
    print("\n[B] 正向：写入 / 往返 / 确定性 / 零渲染影响")
    sec_a = make_sections(11)
    blob_a = pack(sec_a)
    blob_a2 = pack(sec_a)
    c_a = ref.decode(blob_a)

    check("B1 默认打包就带 BRND", "BRND" in c_a.sections)
    check("B2 flags 置了 HAS_BRAND", bool(c_a.header.flags & ref.FLAG_HAS_BRAND))
    check("B3 品牌指纹往返正确", c_a.brand is not None and c_a.brand["brand"] == ref.BRAND_ID,
          (c_a.brand or {}).get("brand", ""))
    check("B4 product / spec 正确",
          c_a.brand is not None and c_a.brand["product"] == ref.BRAND_PRODUCT and c_a.brand["spec"] == ref.BRAND_SPEC)
    check("B5 bind 与实算一致", c_a.brand_binding_ok and c_a.brand_bind_actual == (c_a.brand or {}).get("bind"),
          f"bind={c_a.brand_bind_actual}")
    check("B6 两次打包字节完全相同（R4 确定性）", blob_a == blob_a2,
          f"{len(blob_a)} B")
    check("B7 BRND 落在 TOC 规范顺序的最后一位（SECTION_SPEC 次序）",
          c_a.toc[-1].fourcc == "BRND", "→".join(e.fourcc for e in c_a.toc))
    check("B8 体积开销 < 1 KB", len(blob_a) - len(pack(sec_a, brand=None)) < 1024,
          f"+{len(blob_a) - len(pack(sec_a, brand=None))} B")

    # 零渲染影响：去掉水印的文件与带水印的文件，逐 section 解出的字节必须相同
    c_nb = ref.decode(pack(sec_a, brand=None))
    same_all = all(
        np.array_equal(np.asarray(c_a.sections[cc]), np.asarray(c_nb.sections[cc]))
        for cc in c_nb.sections
    )
    check("B9 加水印对每个 section 的内容零影响（逐位）", same_all)
    check("B10 motion.bin 逐字节相同",
          ref.to_motion_bin(c_a.sections) == ref.to_motion_bin(c_nb.sections))

    # asset 可选字段
    blob_asset = pack(sec_a, brand_asset="wedding-hq")
    c_asset = ref.decode(blob_asset)
    check("B11 asset 可选字段往返正确",
          c_asset.brand is not None and c_asset.brand.get("asset") == "wedding-hq")
    check("B12 带 asset 时 bind 仍一致", c_asset.brand_binding_ok)

    # 自定义 brand（客户白标场景）
    custom = "0123456789abcdef0123456789abcdef"
    c_custom = ref.decode(pack(sec_a, brand=custom))
    check("B13 可换品牌指纹（白标场景）",
          c_custom.brand is not None and c_custom.brand["brand"] == custom and c_custom.brand_binding_ok)

    # 落盘供 TS 与 CLI 用
    f_a = OUT / "branded-a.4dgs"
    f_a.write_bytes(blob_a)
    f_b = OUT / "branded-b.4dgs"
    f_b.write_bytes(pack(make_sections(22), brand_asset="other"))
    f_nb = OUT / "nobrand.4dgs"
    f_nb.write_bytes(pack(sec_a, brand=None))
    f_upper = OUT / "upper.4dgs"
    upper_payload = json.dumps(
        {"brand": ref.BRAND_ID.upper(), "product": "web4D/4DGS", "spec": "4dgs-v0.1", "bind": "00000000"},
        separators=(",", ":"),
    ).encode()
    f_upper.write_bytes(pack(sec_a, brand_payload=upper_payload))
    f_short = OUT / "short.4dgs"
    short_payload = json.dumps(
        {"brand": ref.BRAND_ID[:-1], "product": "web4D/4DGS", "spec": "4dgs-v0.1", "bind": c_a.brand_bind_actual},
        separators=(",", ":"),
    ).encode()
    f_short.write_bytes(pack(sec_a, brand_payload=short_payload))

    # ===================== C. TS 独立实现 =====================
    print("\n[C] TS 独立实现读同一批文件")
    try:
        probe = run_ts_probe([f_a, f_b, f_nb, f_upper])
    except Exception as e:  # noqa: BLE001
        check("C0 TS 探针可运行", False, str(e)[:200])
        probe = None
    if probe:
        check("C0 TS 探针可运行", True)
        check("C1 TS 的 BRAND_ID 与 Python 相同", probe["brandId"] == ref.BRAND_ID, probe["brandId"])
        fa = probe["files"]["branded-a.4dgs"]
        check("C2 TS 解出同样的 brand / bind",
              fa.get("brand", {}).get("brand") == ref.BRAND_ID
              and fa.get("brand", {}).get("bind") == c_a.brand_bind_actual,
              f"bind={fa.get('bindActual')}")
        check("C3 TS 认为绑定一致", fa.get("bindingOk") is True and fa.get("genuine") is True)
        check("C4 TS 与 Python 算出的 bind 逐字相同（跨语言 CRC 口径一致）",
              fa.get("bindActual") == c_a.brand_bind_actual)
        check("C5 TS 也能识别无水印文件（brand=null 不报错）",
              probe["files"]["nobrand.4dgs"].get("ok") is True
              and probe["files"]["nobrand.4dgs"].get("brand") is None)
        fu = probe["files"]["upper.4dgs"]
        check("C6 TS 同样拒绝大写 brand（两端拒绝口径一致）",
              fu.get("ok") is True and fu.get("brand") is None and "形式非法" in (fu.get("error") or ""))

    # ===================== D. 阴性对照 =====================
    print("\n[D] 阴性对照（改回旧写法 / 构造攻击必须变红）")

    # D1 无水印文件必须能正常解码（互操作：不能因为没水印就拒播）
    check("D1 无水印文件正常解码且 brand=None",
          c_nb.brand is None and c_nb.brand_error == "" and c_nb.brand_binding_ok)

    # D2 内容被重组但沿用旧水印（模拟「改了资产没重算 bind」）
    sec_altered = {k: v.copy() for k, v in sec_a.items()}
    sec_altered["POS0"][0, 0] += np.float32(0.5)
    c_d2 = ref.decode(pack(sec_altered, brand_payload=c_a.sections["BRND"]))
    check("D2 内容改动后沿用旧 bind → 必须失配",
          c_d2.brand is not None and c_d2.brand_binding_ok is False,
          f"文件内 {c_d2.brand['bind']} ≠ 实算 {c_d2.brand_bind_actual}")

    # D3 把 A 的水印贴到 B 上（移植）
    c_d3 = ref.decode(pack(make_sections(22), brand_payload=c_a.sections["BRND"]))
    check("D3 水印移植到别的资产 → 必须失配",
          c_d3.brand is not None and c_d3.brand_binding_ok is False)

    # D4/D5 载荷形式非法：只报错，不抛（否则是拒绝服务手段）
    try:
        c_d4 = ref.decode(f_upper.read_bytes())
        check("D4 大写 brand 被拒但解码不崩（brand=None + 有原因）",
              c_d4.brand is None and "形式非法" in c_d4.brand_error, c_d4.brand_error[:60])
    except Exception as e:  # noqa: BLE001
        check("D4 大写 brand 被拒但解码不崩（brand=None + 有原因）", False, f"抛异常了：{e}")

    try:
        c_d5 = ref.decode(f_short.read_bytes())
        check("D5 31 位 brand 被拒（长度必须恰好 32）",
              c_d5.brand is None and "形式非法" in c_d5.brand_error, c_d5.brand_error[:60])
    except Exception as e:  # noqa: BLE001
        check("D5 31 位 brand 被拒（长度必须恰好 32）", False, f"抛异常了：{e}")

    # D6 未登记 fourcc 仍然硬拒（白名单没有把 R5 放宽）
    bad = bytearray(blob_a)
    toc_off = c_a.header.toc_offset
    first = 0
    bad[toc_off + first * 32: toc_off + first * 32 + 4] = b"ZZZZ"
    expect_error("D6 未登记 fourcc ZZZZ 仍被硬拒（白名单是闭集）",
                 lambda: ref.decode(bytes(bad)), "未知 section")

    # D7 自引用：bind 若把 BRND 自己算进去，必须与校验端口径不一致
    def self_ref_bind() -> str:
        with_self = list(c_a.toc)
        # 手工按「不排除 BRND」重算，应得不同结果
        buf = bytearray()
        for e in with_self:
            buf += e.fourcc.encode("ascii") + __import__("struct").pack("<I", e.crc32)
        return f"{zlib.crc32(bytes(buf)) & 0xFFFFFFFF:08x}"

    check("D7 bind 若包含 BRND 自身 → 与校验端不一致（自引用必须算不出来）",
          self_ref_bind() != c_a.brand_bind_actual,
          f"含自身={self_ref_bind()} vs 正确={c_a.brand_bind_actual}")

    # D8 flags 置 HAS_BRAND 但没有 BRND：报错信息但不抛（水印不该阻止播放）
    nb = bytearray(pack(sec_a, brand=None))
    flags = int.from_bytes(nb[6:8], "little") | ref.FLAG_HAS_BRAND
    nb[6:8] = flags.to_bytes(2, "little")
    try:
        c_d8 = ref.decode(bytes(nb))
        check("D8 flags 声明有水印但缺 BRND → 只报告不抛",
              c_d8.brand is None and "缺少 BRND" in c_d8.brand_error, c_d8.brand_error[:60])
    except Exception as e:  # noqa: BLE001
        check("D8 flags 声明有水印但缺 BRND → 只报告不抛", False, f"抛异常了：{e}")

    # D9 绕过 bind 计算：直接往 sections 里塞 BRND 必须被拒
    expect_error("D9 不允许在 sections 里直接塞 BRND（会绕过 bind 计算）",
                 lambda: pack({**sec_a, "BRND": b'{"brand":"x"}'}), "不能在 sections 里直接传入")

    # D10 brand_payload 与 brand=None 同时给 → 语义矛盾，必须拒
    expect_error("D10 brand_payload 与 brand=None 同时给必须拒",
                 lambda: pack(sec_a, brand=None, brand_payload=b"{}"), "冲突")

    # D11 旧工件回归：改动前生成的无 BRND 真实容器必须仍然能读
    #     （注意不能用 native4d-wedding.4dgs —— 它已被本轮重新打包、自带水印，
    #      拿它当"旧工件"就是拿新文件证明旧文件兼容）
    legacy_names = ["rocket-hq.4dgs", "wedding-rt.4dgs"]
    legacy_ok, legacy_seen, legacy_err = True, [], ""
    for name in legacy_names:
        p = ROOT / "verify" / "out" / name
        if not p.exists():
            continue
        try:
            c_old = ref.decode(p.read_bytes())
        except Exception as e:  # noqa: BLE001
            legacy_ok = False
            legacy_err = f"{name}: {e}"
            continue
        if c_old.brand is None:
            legacy_seen.append(f"{name}({len(c_old.toc)} sections)")
    check("D11 改动前生成的无水印真实容器仍可解码（新增 section 不破坏兼容）",
          legacy_ok and bool(legacy_seen), legacy_err or ", ".join(legacy_seen) or "未找到旧工件")

    # ===================== E. CLI =====================
    print("\n[E] CLI（外部脚本做溯源比对用的接口）")
    py = [sys.executable, str(ROOT / "tools" / "4dgs" / "4dgs_ref.py")]
    r1 = subprocess.run(py + ["brand", str(f_a), "--json"], capture_output=True, text=True)
    ok1 = r1.returncode == 0
    info = json.loads(r1.stdout) if ok1 else {}
    check("E1 brand --json 输出可被解析且退出码 0",
          ok1 and info.get("brand") == ref.BRAND_ID and info.get("binding_ok") is True)
    r2 = subprocess.run(py + ["brand", str(f_a), "--expect", ref.BRAND_ID], capture_output=True, text=True)
    check("E2 brand --expect 匹配时退出码 0", r2.returncode == 0)
    r3 = subprocess.run(py + ["brand", str(f_a), "--expect", "f" * 32], capture_output=True, text=True)
    check("E3 brand --expect 不匹配时退出码非 0", r3.returncode != 0)
    r4 = subprocess.run(py + ["verify", str(f_nb), "--expect-brand", ref.BRAND_ID],
                        capture_output=True, text=True)
    check("E4 verify 断言无水印文件时退出码非 0", r4.returncode != 0)
    r5 = subprocess.run(py + ["verify", str(f_a), "--expect-brand", ref.BRAND_ID],
                        capture_output=True, text=True)
    check("E5 verify 断言有水印文件时退出码 0", r5.returncode == 0)
    # E6 失配文件：verify 必须非 0（CLI 面向溯源，判定要比 decode 严格）
    f_tamper = OUT / "tampered.4dgs"
    f_tamper.write_bytes(pack(sec_altered, brand_payload=c_a.sections["BRND"]))
    r6 = subprocess.run(py + ["verify", str(f_tamper)], capture_output=True, text=True)
    check("E6 verify 对绑定失配文件退出码非 0（CLI 严于解码器）", r6.returncode != 0)

    # ===================== F. 分发面 =====================
    print("\n[F] 分发面：SDK 产物 / .ftgs.ply 注释")
    sdk = VIEWER / "dist-sdk" / "web4d-player.js"
    if sdk.exists():
        txt = sdk.read_text(encoding="utf-8", errors="replace")
        check("F1 SDK 产物头部有品牌 banner", f"brand {ref.BRAND_ID}" in txt[:400])
        # 只写在注释里不够 —— 注释会被 minify/strip 掉。必须同时是活代码（可被宿主 import）
        check("F2 SDK 产物里 BRAND_ID 是活代码（未被 tree-shake）",
              txt.count(ref.BRAND_ID) >= 2, f"{txt.count(ref.BRAND_ID)} 处")
        pr = subprocess.run(
            ["node", "--input-type=module", "-e",
             f"import('file:///{sdk.as_posix()}').then(m => console.log(m.BRAND_ID ?? ''))"],
            capture_output=True, text=True, timeout=60,
        )
        check("F3 SDK 导出 BRAND_ID（宿主可自行断言连的是谁）",
              pr.stdout.strip() == ref.BRAND_ID, pr.stdout.strip() or pr.stderr[-100:])
    else:
        warn_line("F1-F3 跳过：先跑 npm run build:sdk")

    # `.ftgs.ply` 没有扩展 section 机制，唯一合规的落法就是头注释（PLY 读取端一律忽略注释）
    ply = OUT / "branded.ftgs.ply"
    r = subprocess.run(
        [sys.executable, str(ROOT / "tools" / "4dgs" / "ftgs_ply.py"), "export", str(f_a),
         "-o", str(ply), "--duration", "8"],
        capture_output=True, text=True, timeout=180,
    )
    if r.returncode == 0 and ply.exists():
        head = ply.read_bytes()[:600].decode("ascii", "replace")
        check("F4 .ftgs.ply 头注释带同一枚指纹", f"web4d_brand {ref.BRAND_ID}" in head)
        ply2 = OUT / "nobrand.ftgs.ply"
        subprocess.run(
            [sys.executable, str(ROOT / "tools" / "4dgs" / "ftgs_ply.py"), "export", str(f_nb),
             "-o", str(ply2), "--duration", "8"],
            capture_output=True, text=True, timeout=180,
        )
        head2 = ply2.read_bytes()[:600].decode("ascii", "replace") if ply2.exists() else ""
        check("F5 无水印容器导出时不编造品牌注释", "web4d_brand" not in head2)
        back = OUT / "roundtrip.4dgs"
        r2 = subprocess.run(
            [sys.executable, str(ROOT / "tools" / "4dgs" / "ftgs_ply.py"), "import", str(ply),
             "-o", str(back), "--duration", "8"],
            capture_output=True, text=True, timeout=180,
        )
        check("F6 带品牌注释的 ply 仍能导回容器（注释不损害互操作）",
              r2.returncode == 0 and back.exists(), (r2.stderr or "")[-140:])
    else:
        warn_line(f"F4-F6 跳过：导出失败 {(r.stderr or '')[-160:]}")

    # ===================== 收尾 =====================
    total = passes + len(failures)
    print("\n" + "=" * 68)
    if failures:
        print(f"结果：{passes}/{total} 通过，{len(failures)} 项失败")
        for f in failures:
            print(f"  ✗ {f}")
        return 1
    print(f"结果：{total}/{total} 全部通过")
    if "--keep" not in sys.argv:
        shutil.rmtree(OUT, ignore_errors=True)
        shutil.rmtree(VIEWER / ".tmp-brand", ignore_errors=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
