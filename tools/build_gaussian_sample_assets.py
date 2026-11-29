#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成 4DGS 原生格式的最小合法测试样本（完全自建，零许可风险、零外网）。

字段契约逐行来自本项目自身加载器，不是凭猜测：
  * PLY   : 4dgs-viewer/src/io/ply_loader.ts:255-294 (parseHeader)、:326-337 (parseBinaryVertices)、
            :183-212 (getFieldIndices / validateRequiredFields 共 14 个必需字段)、
            4dgs-viewer/src/io/universal_loader.ts:298-317 (is3dgsPlyFromHeader 关键字)。
  * SPLAT : 4dgs-viewer/src/io/splat_loader.ts:28 (SPLAT_SIZE=32)、:50-70 字段顺序。

产物写到 4dgs-viewer/public/models/compliant/gaussian/；
阴性对照（截断 / 缺字段）写到 verify/out/audit/gaussian-negative/，**不进资产目录**。
"""
from __future__ import annotations

import json
import pathlib
import struct

ROOT = pathlib.Path(__file__).resolve().parents[1]
OUT = ROOT / "4dgs-viewer/public/models/compliant/gaussian"
NEG = ROOT / "verify/out/audit/gaussian-negative"
SH_C0 = 0.28209479177387814

PLY_PROPS = [
    "x", "y", "z",
    "nx", "ny", "nz",
    "f_dc_0", "f_dc_1", "f_dc_2",
    "opacity",
    "scale_0", "scale_1", "scale_2",
    "rot_0", "rot_1", "rot_2", "rot_3",
]

# 8 个立方体角点，颜色随位置渐变；尺度小、不透明度高，便于离线投影看出形态
POINTS = []
for ix in (0, 1):
    for iy in (0, 1):
        for iz in (0, 1):
            x, y, z = (ix - 0.5) * 0.8, (iy - 0.5) * 0.8, (iz - 0.5) * 0.8
            r, g, b = 0.25 + 0.6 * ix, 0.25 + 0.6 * iy, 0.25 + 0.6 * iz
            POINTS.append({
                "pos": (x, y, z),
                "color": (r, g, b),
                "opacity": 0.92,
                "scale": (0.055, 0.055, 0.055),
                "rot": (0.0, 0.0, 0.0, 1.0),
            })


def build_ply() -> bytes:
    lines = ["ply", "format binary_little_endian 1.0",
             f"element vertex {len(POINTS)}"]
    lines += [f"property float {p}" for p in PLY_PROPS]
    lines.append("end_header")
    header = ("\n".join(lines) + "\n").encode("ascii")
    body = bytearray()
    for p in POINTS:
        x, y, z = p["pos"]
        r, g, b = p["color"]
        vals = [
            x, y, z, 0.0, 0.0, 0.0,
            (r - 0.5) / SH_C0, (g - 0.5) / SH_C0, (b - 0.5) / SH_C0,
            p["opacity"],
            *p["scale"], *p["rot"],
        ]
        assert len(vals) == len(PLY_PROPS), (len(vals), len(PLY_PROPS))
        body += struct.pack("<" + "f" * len(vals), *vals)
    return header + bytes(body)


def build_splat() -> bytes:
    out = bytearray()
    for p in POINTS:
        x, y, z = p["pos"]
        sx, sy, sz = p["scale"]
        r, g, b = p["color"]
        qx, qy, qz, qw = p["rot"]
        out += struct.pack("<6f", x, y, z, sx, sy, sz)
        out += bytes([
            round(r * 255), round(g * 255), round(b * 255), round(p["opacity"] * 255),
        ])
        # splat_loader: q = (u8/255)*2 - 1，所以 u8 = (q+1)/2*255
        out += bytes([round((v + 1) / 2 * 255) for v in (qx, qy, qz, qw)])
    assert len(out) == len(POINTS) * 32, len(out)
    return bytes(out)


def main() -> int:
    OUT.mkdir(parents=True, exist_ok=True)
    NEG.mkdir(parents=True, exist_ok=True)

    ply, splat = build_ply(), build_splat()
    (OUT / "sample-8points.ply").write_bytes(ply)
    (OUT / "sample-8points.splat").write_bytes(splat)

    # 阴性对照 1：截断的 SPLAT（长度不是 32 的倍数）→ 校验器必须判失败
    (NEG / "BROKEN-truncated.splat").write_bytes(splat[:-7])
    # 阴性对照 2：PLY 缺 rot_3 关键字 → is3dgsPlyFromHeader 必须判 false
    header_txt = ply.split(b"end_header\n")[0].decode("ascii")
    broken_header = header_txt.replace("property float rot_3\n", "") + "end_header\n"
    (NEG / "BROKEN-missing-rot3.ply").write_bytes(
        broken_header.encode("ascii") + ply.split(b"end_header\n")[1]
    )

    meta = {
        "license": "自建样本，web4D 项目自有；无第三方版权与署名义务",
        "contract_source": {
            "ply": [
                "4dgs-viewer/src/io/ply_loader.ts:255-294 parseHeader",
                "4dgs-viewer/src/io/ply_loader.ts:326-337 parseBinaryVertices",
                "4dgs-viewer/src/io/ply_loader.ts:183-212 14 个必需字段",
                "4dgs-viewer/src/io/universal_loader.ts:298-317 is3dgsPlyFromHeader",
            ],
            "splat": [
                "4dgs-viewer/src/io/splat_loader.ts:28 SPLAT_SIZE=32",
                "4dgs-viewer/src/io/splat_loader.ts:50-70 字段顺序",
            ],
        },
        "points": len(POINTS),
        "ply_props": PLY_PROPS,
        "splat_bytes_per_point": 32,
        "purpose": "viewer 声明支持 .ply/.splat 但本地此前无样本；用于加载器分派、字段解析与降级路径的研发测试",
        "negative_controls": [
            "verify/out/audit/gaussian-negative/BROKEN-truncated.splat: 长度非 32 倍数，必须判红",
            "verify/out/audit/gaussian-negative/BROKEN-missing-rot3.ply: 缺 rot_3，3DGS 检测必须判 false",
        ],
    }
    (OUT / "SAMPLES.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"PLY   {len(ply)} bytes  props={len(PLY_PROPS)}  points={len(POINTS)}")
    print(f"SPLAT {len(splat)} bytes  stride=32  points={len(POINTS)}")
    print(f"阴性对照 2 份 -> {NEG}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
