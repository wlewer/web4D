#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
.4dgs 容器验收（v0.1）
======================

判据分层，每层都写清「改回旧写法后哪个指标必须变红」：

  A. 可重现构建 —— 同一输入两次打包必须字节相同
  B. 静态属性保真 —— POS0/COV6/OPAC 与源 ONNX initializer **逐位相同**
  C. 时间通道等价 —— 容器重组出的 motion.bin 与流水线产物 **逐字节相同**
  D. 3D 降级 —— 剥掉时间通道后容器仍可读，静态属性不变（证明「超集」而非「新格式」）
  E. 阴性对照 —— 7 组篡改必须全部报错（CRC / 越界 / 点数 / fourcc / codec / flags 双向）

用法：
    python verify/check_4dgs_container.py \
        --onnx 4dgs-viewer/public/models/native4d-wedding.onnx \
        --motion 4dgs-viewer/public/models/native4d-wedding.motion.bin \
        --workdir verify/out
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import struct
import sys

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tools", "4dgs"))

import onnx  # noqa: E402
from onnx import numpy_helper  # noqa: E402

import importlib  # noqa: E402

ref = importlib.import_module("4dgs_ref")

PASS, FAIL = "✓", "✗"
_failures: list[str] = []


def check(name: str, ok: bool, detail: str = "") -> bool:
    print(f"  [{PASS if ok else FAIL}] {name}{('  ' + detail) if detail else ''}")
    if not ok:
        _failures.append(name)
    return ok


def expect_error(name: str, fn) -> bool:
    """阴性对照：必须抛错才算通过。"""
    try:
        fn()
    except Exception as exc:  # noqa: BLE001
        msg = str(exc).replace("\n", " ")[:110]
        print(f"  [{PASS}] {name}  →  已拒绝：{type(exc).__name__}: {msg}")
        return True
    print(f"  [{FAIL}] {name}  →  居然接受了篡改文件（判据失效）")
    _failures.append(name)
    return False


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--onnx", required=True)
    ap.add_argument("--motion", required=True)
    ap.add_argument("--workdir", default="verify/out")
    args = ap.parse_args()
    os.makedirs(args.workdir, exist_ok=True)

    print("=" * 78)
    print("4DGS 容器 v0.1 验收")
    print("=" * 78)

    # ---------------------------------------------------------------- 打包
    print("\n[0] 从流水线产物打包")
    sections, ctx = ref.sections_from_pipeline(args.onnx, args.motion)
    blob = ref.encode(
        sections,
        num_points=ctx["num_points"],
        sh_degree=ctx["sh_degree"],
        start_time=ctx["start_time"],
        duration=ctx["duration"],
    )
    out_path = os.path.join(args.workdir, "native4d-wedding.4dgs")
    with open(out_path, "wb") as f:
        f.write(blob)
    onnx_size = os.path.getsize(args.onnx)
    print(f"  {out_path}  {len(blob)/1e6:.2f} MB · {ctx['num_points']} 点 · "
          f"sh_degree={ctx['sh_degree']} · {len(ref.decode(blob).toc)} sections")

    # ------------------------------------------------- A. 可重现构建
    print("\n[A] 可重现构建（同输入两次打包字节相同）")
    blob2 = ref.encode(
        sections,
        num_points=ctx["num_points"],
        sh_degree=ctx["sh_degree"],
        start_time=ctx["start_time"],
        duration=ctx["duration"],
    )
    check("两次打包 sha256 相同", blob == blob2,
          hashlib.sha256(blob).hexdigest()[:16])

    # ------------------------------------------------- B. 静态属性保真
    print("\n[B] 静态属性保真（与源 ONNX initializer 比对）")
    c = ref.decode(blob)
    init = {i.name: numpy_helper.to_array(i) for i in onnx.load(args.onnx).graph.initializer}

    for fourcc, src in (("POS0", "POS0"), ("COV6", "COV6")):
        got = c.sections[fourcc]
        want = np.asarray(init[src], dtype=np.float32)
        same_bits = got.tobytes() == np.ascontiguousarray(want, dtype="<f4").tobytes()
        check(f"{fourcc} 逐位相同 ({got.shape})", same_bits,
              "max|Δ|=%g" % float(np.max(np.abs(got - want))) if not same_bits else "")

    opac = c.sections["OPAC"]
    want_op = np.asarray(init["OP0"], dtype=np.float32).reshape(-1)
    check(f"OPAC 逐位相同 ({opac.shape})",
          opac.tobytes() == np.ascontiguousarray(want_op, dtype="<f4").tobytes())

    sh = c.sections["SH0C"]
    want_sh = np.asarray(init["COLOR"], dtype=np.float32)[:, :3]
    # f16 存储：误差必须落在 f16 单 ulp 内（相对 2^-11）
    diff = np.abs(sh.astype(np.float32) - want_sh)
    ulp = np.abs(want_sh) * 2.0 ** -11 + 2.0 ** -24
    check(f"SH0C 在 f16 精度内 ({sh.shape})", bool(np.all(diff <= ulp)),
          f"max|Δ|={diff.max():.3e}")

    # ------------------------------------------------- C. 时间通道等价
    print("\n[C] 时间通道等价（容器 → motion.bin 必须逐字节相同）")
    motion_src = open(args.motion, "rb").read()
    motion_rt = ref.to_motion_bin(c.sections)
    check("motion.bin 逐字节相同", motion_rt == motion_src,
          f"{len(motion_rt)} B = {len(motion_rt)//12} 点 × 12 B")

    # 再验一遍数值语义（字节相同 ≠ 语义正确，双向锁）
    words = np.frombuffer(motion_rt, dtype=np.uint32).reshape(-1, 3)
    w0 = words[:, 0].copy().view(np.float16).reshape(-1, 2)
    w1 = words[:, 1].copy().view(np.float16).reshape(-1, 2)
    w2 = words[:, 2].copy().view(np.float16).reshape(-1, 2)
    mut_dec = w1[:, 1].astype(np.float32)
    sgt_dec = w2[:, 0].astype(np.float32)
    # muT 的「源」有两套，而且**本来就是不同的编码**：
    #   - 给了 --motion：源 = motion.bin 里的 muT（训练侧真实时间窗）
    #   - 没给 --motion：源 = ONNX init 的 MUT（可能被 span 缩放 / clamp 过）
    # 拿这两者互相比较，会把「两条来源本来就不等」误判成「往返有损」——
    # 实测 max|Δ| = 8.21s 全部来自这个口径错误，而 MUT0 的真实往返误差是 0.0。
    # 所以这里按实际使用的那条源来判，并把两者之间的差值只当作信息打印。
    if ctx.get("source_motion"):
        src_words = np.frombuffer(motion_src, dtype=np.uint32).reshape(-1, 3)
        src_mut = src_words[:, 1].copy().view(np.float16).reshape(-1, 2)[:, 1]
        check("muT 与源文件 motion.bin 的位模式逐点一致",
              bool(np.array_equal(mut_dec.astype(np.float16), src_mut)),
              f"{src_mut.size} 点 · max|Δ|={np.max(np.abs(mut_dec - src_mut.astype(np.float32))):.6f}s")
        onnx_mut = np.asarray(init["MUT"], dtype=np.float32).reshape(-1)
        print(f"      · 参考：ONNX init MUT 与 motion.bin muT 相差 max|Δ|="
              f"{np.max(np.abs(onnx_mut - src_mut.astype(np.float32))):.4f}s"
              "（两种编码本就不同，不作为判据）")
    else:
        mut_src = np.asarray(init["MUT"], dtype=np.float32).reshape(-1)
        check("muT 数值与源一致（ONNX init，f16 误差内）",
              bool(np.max(np.abs(mut_dec - mut_src)) < 0.02),
              f"max|Δ|={np.max(np.abs(mut_dec - mut_src)):.4f}s")
    check("sigmaT 分布合理（中位 < 1s，非全 0/全无穷）",
          1e-4 < float(np.median(sgt_dec)) < 1.0,
          f"median={float(np.median(sgt_dec)):.4f}")

    # ------------------------------------------------- D. 3D 降级
    print("\n[D] 3D 降级（剥掉时间通道后仍可读，静态属性不变）")
    only_static = {k: v for k, v in sections.items() if k not in ("MOTN", "MUT0", "SGMT")}
    static_blob = ref.encode(only_static, num_points=ctx["num_points"],
                             sh_degree=ctx["sh_degree"], duration=ctx["duration"])
    cs = ref.decode(static_blob)
    check("静态容器可解码且无运动 flag", not (cs.header.flags & ref.FLAG_HAS_MOTION),
          f"{len(static_blob)/1e6:.2f} MB")
    check("静态路径 POS0 与全量容器一致",
          cs.sections["POS0"].tobytes() == c.sections["POS0"].tobytes())
    try:
        cs_try = ref.to_motion_bin(cs.sections)
        check("静态容器调用 to_motion_bin 应报错", False, f"返回了 {len(cs_try)} B")
    except ref.FourDGSFormatError:
        check("静态容器调用 to_motion_bin 正确报错", True)

    # ------------------------------------------------- E. 阴性对照
    print("\n[E] 阴性对照（篡改文件必须被拒绝）")
    base = bytearray(blob)
    toc0 = struct.unpack_from("<I", base, 28)[0]
    pos0_off = struct.unpack_from("<Q", base, toc0 + 16)[0]

    b1 = bytearray(base)
    b1[pos0_off + 100] ^= 0xFF
    expect_error("翻转 POS0 数据内 1 字节", lambda: ref.decode(bytes(b1)))

    expect_error("截断尾部 1024 字节", lambda: ref.decode(bytes(base[:-1024])))

    b3 = bytearray(base)
    struct.pack_into("<I", b3, 8, ctx["num_points"] + 1)
    expect_error("header.num_points +1", lambda: ref.decode(bytes(b3)))

    b4 = bytearray(base)
    b4[toc0: toc0 + 4] = b"ZZZZ"
    expect_error("TOC 里 fourcc 改成 ZZZZ", lambda: ref.decode(bytes(b4)))

    b5 = bytearray(base)
    b5[toc0 + 4] = 2  # codec = zstd
    expect_error("codec 改成未实现的 2(zstd)", lambda: ref.decode(bytes(b5)))

    b6 = bytearray(base)
    flags = struct.unpack_from("<H", b6, 6)[0] & ~ref.FLAG_HAS_MOTION
    struct.pack_into("<H", b6, 6, flags)
    expect_error("flags 抹掉 FLAG_HAS_MOTION（section 仍在）", lambda: ref.decode(bytes(b6)))

    b7 = bytearray(base)
    struct.pack_into("<I", b7, 24, 6)  # sectionCount 8 → 6，丢掉 MUT0/SGMT
    expect_error("sectionCount 8→6（时间通道残缺）", lambda: ref.decode(bytes(b7)))

    # ------------------------------------------------- 体积 / 摘要
    print("\n[F] 体积与摘要")
    report = {
        "container_bytes": len(blob),
        "onnx_bytes": onnx_size,
        "motion_bin_bytes": len(motion_src),
        "ratio_vs_onnx": round(onnx_size / len(blob), 2),
        "num_points": ctx["num_points"],
        "sections": [
            {"fourcc": e.fourcc, "codec": e.codec,
             "raw_bytes": e.raw_size, "stored_bytes": e.stored_size}
            for e in c.toc
        ],
    }
    print(f"  容器 {len(blob)/1e6:.2f} MB  vs  ONNX {onnx_size/1e6:.2f} MB"
          f"  →  {report['ratio_vs_onnx']}×")
    for row in report["sections"]:
        print(f"    {row['fourcc']}  codec={row['codec']}  "
              f"raw={row['raw_bytes']/1e6:6.2f} MB  stored={row['stored_bytes']/1e6:6.2f} MB")

    summary = ref.summarize(blob)
    # 必须记下夹具来自哪个源资产：同一个「婚礼 400k」有降级基线与 HQ 两份 ONNX，
    # 前者无 SHAM、后者带 SHAM（多一个 section、体积差约 0.14 MB）。
    # 不记来源的话，换一次 --onnx 就会让下游（平台导入的采样律实验、TSOG 体积对比）
    # 悄悄测到另一个资产，数字变了却看不出原因。
    summary["source"] = {
        "onnx": os.path.basename(os.path.abspath(args.onnx)),
        "onnx_bytes": onnx_size,
        "motion": os.path.basename(os.path.abspath(args.motion)),
        "motion_bytes": len(motion_src),
    }
    summary_path = os.path.join(args.workdir, "container-summary.json")
    with open(summary_path, "w", encoding="utf-8") as f:
        json.dump(summary, f, ensure_ascii=False, indent=2)
    print(f"  摘要写入 {summary_path}（供 TS 独立实现对照）")

    print("\n" + "=" * 78)
    if _failures:
        print(f"FAILED · {len(_failures)} 项未通过：{_failures}")
        return 1
    print("ALL GREEN · 容器 v0.1 全部判据通过")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
