#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
4DGS 容器（.4dgs）参考编解码器 · 规范版本 v0.1
================================================

本文件是 `spec/4dgs-container-v0.1.md` 的**可执行定义**：字节布局、字段语义、
校验规则以本实现为准，文档与实现不一致时属于缺陷。

设计约束（三条不可妥协）
------------------------
1. **超集而非新格式**：静态属性（位置/协方差/不透明度/SH）与 SPZ v4 语义一一对应，
   3D 阅读器可以只读静态 section 直接出画面；时间通道是「附加 section」，
   忽略它得到的是 t=muT 处的静态高斯场（灰阶正确的降级，不是垃圾）。
2. **零损失静态直映**：POS0 / COV6 / OPAC 以 float32 原样存储，读写逐位相同；
   不做量化，不引入第三方量化实现（避免成为「只有我们能读」的格式）。
3. **时间通道 = GPU 契约精度**：MOTN/MUT0/SGMT 用 binary16 存储，
   与 WebGPU storage buffer 契约（每点 12 B）精度一致，
   因此容器可以**字节级无损**还原引擎的 motion.bin。

字节布局
--------
    ┌──────────── 32 B header ────────────┐
    │ magic "4DGS" ... sectionCount/tocOffset │
    ├──────────── TOC (32 B × n) ─────────┤
    ├──────────── padding ────────────────┤
    ├──────────── section data (64 B 对齐) ┤
    └─────────────────────────────────────┘

用法
----
    python tools/4dgs/4dgs_ref.py motionbin in.4dgs out.motion.bin
    python tools/4dgs/4dgs_ref.py dump in.4dgs --json out.json
    python tools/4dgs/4dgs_ref.py verify in.4dgs [--expect-brand <hex>]
    python tools/4dgs/4dgs_ref.py brand in.4dgs [--json] [--expect <hex>]
"""

from __future__ import annotations

import json
import re
import struct
import sys
import zlib
from dataclasses import dataclass, field
from typing import Any

import numpy as np

# ---------------------------------------------------------------------------
# 常量
# ---------------------------------------------------------------------------

MAGIC = b"4DGS"
VERSION_MAJOR = 0
VERSION_MINOR = 1

HEADER_FMT = "<4sBBHIBBBBffII"  # magic, vmaj, vmin, flags, N, shDeg, posEnc, timeEnc, alignLog2, t0, dur, nSec, tocOff
HEADER_SIZE = 32
TOC_ENTRY_SIZE = 32
DEFAULT_ALIGN_LOG2 = 6  # 64 B，GPU copyBufferToBuffer / 结构体对齐友好

# 结构体长度必须与常量严格相等：写错一个字符就会整体移位，
# 而「打包能成功、解码报 TOC 越界」这种症状极难定位，故开机自检。
assert struct.calcsize(HEADER_FMT) == HEADER_SIZE, (
    f"HEADER_FMT 长度 {struct.calcsize(HEADER_FMT)} != HEADER_SIZE {HEADER_SIZE}"
)
assert struct.calcsize("<4sB3xIIQII") == TOC_ENTRY_SIZE, "TOC 项长度不等于 32"

CODEC_RAW = 0
CODEC_DEFLATE = 1
CODEC_ZSTD = 2  # 保留，v0.1 不实现

FLAG_HAS_MOTION = 1 << 0
FLAG_HAS_TIMELINE = 1 << 1
FLAG_HAS_CAMERA = 1 << 2
FLAG_QUANTIZED_POS = 1 << 3  # 保留
FLAG_HAS_INDEX = 1 << 4
FLAG_HAS_SPZ_BLOB = 1 << 5
FLAG_HAS_COLOR_AMP = 1 << 6
FLAG_HAS_BRAND = 1 << 7

#: 品牌指纹（128 bit，小写十六进制）。规范 §5.3 只允许这一种书写形式。
BRAND_ID = "d642a93e514ebf10b22d8d920cbc934d"
BRAND_PRODUCT = "web4D/4DGS"
BRAND_SPEC = "4dgs-v0.1"
BRAND_MAX_BYTES = 512

#: 「可忽略 section」白名单：读取端必须**跳过**而不是报错。
#: 这是闭集 —— 不在集合里的未知 fourcc 仍然硬拒（R5）。
#: 语义 section 与可忽略 section 的区别见规范 §5。
IGNORABLE_FOURCC = frozenset({"BRND"})

#: section 规格表 —— fourcc -> (名称, numpy dtype 字符串, 每点元素数 或 None 表示非逐点)
#: 逐点 section 的 shape 一定是 (N, k)；非逐点 section 是原始字节。
SECTION_SPEC: dict[str, tuple[str, str, int | None]] = {
    "POS0": ("pos0", "<f4", 3),      # 位置（世界坐标，f32 原样）
    "QUAT": ("quat", "<f4", 4),      # 四元数 xyzw（与 SCL0 配套，可选）
    "SCL0": ("scale", "<f4", 3),     # 各轴线尺度（线性值，非 log）
    "COV6": ("cov6", "<f4", 6),      # 上三角协方差 [xx,xy,xz,yy,yz,zz]（引擎直读）
    "OPAC": ("opacity", "<f4", 1),   # 不透明度 [0,1]
    "SH0C": ("sh", "<f2", 3),        # SH 系数，列数 = 3*(deg+1)^2，f16（GPU 契约）
    "SHAM": ("sh_amp", "<f2", 3),    # SH 时间调制振幅（非规范扩展，可选）
    "MOTN": ("motion", "<f2", 3),    # 速度矢量（单位/秒）
    "MUT0": ("mu_t", "<f2", 1),      # 时间窗中心（秒）
    "SGMT": ("sigma_t", "<f2", 1),   # 时间窗半宽（秒）；<=0 表示恒活跃
    "TLIN": ("timeline", None, None),  # UTF-8 JSON
    "CAMT": ("camera", None, None),    # UTF-8 JSON
    "CHNK": ("chunks", "<u4", None),   # (n,4) [t_start_q, t_end_q, point_start, point_count]
    "SPZ4": ("spz", None, None),       # 完整 SPZ v4 blob（互操作透传）
    "BRND": ("brand", None, None),     # 品牌水印 JSON（可忽略 section，见 §5.3）
}

#: 反向索引：语义名 -> fourcc
FOURCC_OF = {name: cc for cc, (name, _dt, _k) in SECTION_SPEC.items()}

REQUIRED_FOURCC = ("POS0", "OPAC", "SH0C")
DYNAMIC_FOURCC = ("MOTN", "MUT0", "SGMT")


class FourDGSFormatError(ValueError):
    """容器损坏 / 版本不兼容 / 语义非法。"""


# ---------------------------------------------------------------------------
# 数据结构
# ---------------------------------------------------------------------------


@dataclass
class Header:
    version_major: int = VERSION_MAJOR
    version_minor: int = VERSION_MINOR
    flags: int = 0
    num_points: int = 0
    sh_degree: int = 0
    pos_encoding: int = 0  # 0=f32（v0.1 唯一实现），1=f16 / 2=q24 保留
    time_encoding: int = 0  # 0=f16（v0.1 唯一实现），1=f32 保留
    align_log2: int = DEFAULT_ALIGN_LOG2
    start_time: float = 0.0
    duration: float = 0.0
    section_count: int = 0
    toc_offset: int = HEADER_SIZE

    def pack(self) -> bytes:
        if not (0 <= self.sh_degree <= 3):
            raise FourDGSFormatError(f"sh_degree 必须在 0..3，实际 {self.sh_degree}")
        if not (0 <= self.align_log2 <= 12):
            raise FourDGSFormatError(f"align_log2 越界：{self.align_log2}")
        return struct.pack(
            HEADER_FMT,
            MAGIC,
            self.version_major,
            self.version_minor,
            self.flags,
            self.num_points,
            self.sh_degree,
            self.pos_encoding,
            self.time_encoding,
            self.align_log2,
            self.start_time,
            self.duration,
            self.section_count,
            self.toc_offset,
        )

    @classmethod
    def unpack(cls, buf: bytes) -> "Header":
        if len(buf) < HEADER_SIZE:
            raise FourDGSFormatError(f"文件过短：{len(buf)} < {HEADER_SIZE}")
        if buf[:4] != MAGIC:
            raise FourDGSFormatError(f"magic 不匹配：{buf[:4]!r} != {MAGIC!r}")
        (
            _magic,
            vmaj,
            vmin,
            flags,
            num_points,
            sh_degree,
            pos_enc,
            time_enc,
            align_log2,
            start_time,
            duration,
            section_count,
            toc_offset,
        ) = struct.unpack_from(HEADER_FMT, buf, 0)
        if vmaj != VERSION_MAJOR:
            raise FourDGSFormatError(f"不支持的 major 版本：{vmaj}（本实现支持 {VERSION_MAJOR}）")
        return cls(
            version_major=vmaj,
            version_minor=vmin,
            flags=flags,
            num_points=num_points,
            sh_degree=sh_degree,
            pos_encoding=pos_enc,
            time_encoding=time_enc,
            align_log2=align_log2,
            start_time=start_time,
            duration=duration,
            section_count=section_count,
            toc_offset=toc_offset,
        )


@dataclass
class TocEntry:
    fourcc: str
    codec: int
    raw_size: int
    stored_size: int
    data_offset: int
    crc32: int

    def pack(self) -> bytes:
        return struct.pack(
            "<4sB3xIIQII",
            self.fourcc.encode("ascii"),
            self.codec,
            self.raw_size,
            self.stored_size,
            self.data_offset,
            self.crc32,
            0,  # reserved
        )

    @classmethod
    def unpack(cls, buf: bytes, off: int) -> "TocEntry":
        cc, codec, raw, stored, doff, crc, _res = struct.unpack_from("<4sB3xIIQII", buf, off)
        try:
            fourcc = cc.decode("ascii")
        except UnicodeDecodeError as exc:  # pragma: no cover
            raise FourDGSFormatError(f"TOC 项 fourcc 非法：{cc!r}") from exc
        return cls(fourcc=fourcc, codec=codec, raw_size=raw, stored_size=stored,
                   data_offset=doff, crc32=crc)


@dataclass
class Container:
    header: Header
    sections: dict[str, Any] = field(default_factory=dict)  # fourcc -> ndarray | bytes
    toc: list[TocEntry] = field(default_factory=list)
    #: 解析出的品牌载荷（无 `BRND` 时 None）。见规范 §5.3。
    brand: dict[str, Any] | None = None
    #: 载荷存在但形式非法时的原因（`brand` 此时为 None）
    brand_error: str = ""
    #: `bind` 与实算是否一致。**失配不抛异常**，只报告（§5.3.3）。
    brand_binding_ok: bool = True
    #: 文件里实际算出的 bind，便于排查（`brand` 缺失时为空串）
    brand_bind_actual: str = ""


# ---------------------------------------------------------------------------
# 编码
# ---------------------------------------------------------------------------


def _align_up(n: int, align: int) -> int:
    return (n + align - 1) // align * align


# ---------------------------------------------------------------------------
# 品牌水印（§5.3）
# ---------------------------------------------------------------------------

_BRAND_RE = re.compile(r"^[0-9a-f]{32}$")
_ASSET_RE = re.compile(r"^[0-9a-z_-]{1,64}$")
_BIND_RE = re.compile(r"^[0-9a-f]{8}$")


def content_bind(toc: list[TocEntry] | list[tuple[str, int]]) -> str:
    """按 §5.3.2 计算内容绑定值。

    入参可以是 `TocEntry` 列表，也可以是 `(fourcc, crc32)` 元组列表。
    `BRND` 自己**必须排除**，否则变成自引用。
    """
    buf = bytearray()
    for e in toc:
        fourcc = e.fourcc if isinstance(e, TocEntry) else e[0]
        crc = e.crc32 if isinstance(e, TocEntry) else e[1]
        if fourcc in IGNORABLE_FOURCC:
            continue
        buf += fourcc.encode("ascii")
        buf += struct.pack("<I", crc & 0xFFFFFFFF)
    return f"{zlib.crc32(bytes(buf)) & 0xFFFFFFFF:08x}"


def make_brand_payload(
    *,
    brand: str = BRAND_ID,
    product: str = BRAND_PRODUCT,
    spec: str = BRAND_SPEC,
    bind: str,
    asset: str | None = None,
) -> bytes:
    """生成 §5.3.1 的载荷字节。键序固定 + 无空白 ⇒ 确定性（R4）。"""
    if not _BRAND_RE.match(brand):
        raise FourDGSFormatError(f"brand 必须是 32 位小写十六进制，实际 {brand!r}")
    if not _BIND_RE.match(bind):
        raise FourDGSFormatError(f"bind 必须是 8 位小写十六进制，实际 {bind!r}")
    if asset is not None and not _ASSET_RE.match(asset):
        raise FourDGSFormatError(f"asset 非法：{asset!r}（允许 [0-9a-z_-]{{1,64}}）")
    # 手写而非 json.dumps：键序在规范里是固定的，用 sort_keys 会让「加字段」改变字节序，
    # 而 dict 顺序又依赖构造顺序 —— 手写下来最不可能被将来的人改坏。
    body = (
        '{"brand":"%s","product":"%s","spec":"%s","bind":"%s"%s}'
        % (brand, product, spec, bind, f',"asset":"{asset}"' if asset else "")
    )
    raw = body.encode("utf-8")
    if len(raw) > BRAND_MAX_BYTES:
        raise FourDGSFormatError(f"品牌载荷 {len(raw)} B 超过上限 {BRAND_MAX_BYTES} B")
    return raw


def parse_brand_payload(raw: bytes) -> tuple[dict[str, Any] | None, str]:
    """解析并严格校验品牌载荷。返回 (payload, error)；error 非空表示形式非法。"""
    if len(raw) > BRAND_MAX_BYTES:
        return None, f"载荷 {len(raw)} B 超过上限 {BRAND_MAX_BYTES} B"
    try:
        obj = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as e:
        return None, f"载荷不是合法 UTF-8 JSON：{e}"
    if not isinstance(obj, dict):
        return None, "载荷必须是 JSON 对象"
    for k in ("brand", "product", "spec", "bind"):
        if not isinstance(obj.get(k), str) or not obj[k]:
            return None, f"缺少必需字符串键 {k!r}"
    if not _BRAND_RE.match(obj["brand"]):
        return None, (
            f"brand 形式非法：{obj['brand']!r}（规范 §5.3.1 只接受 32 位小写十六进制；"
            f"大写/连字符会让溯源比对静默漏数）"
        )
    if not _BIND_RE.match(obj["bind"]):
        return None, f"bind 形式非法：{obj['bind']!r}"
    if obj.get("asset") is not None and not (
        isinstance(obj["asset"], str) and _ASSET_RE.match(obj["asset"])
    ):
        return None, f"asset 形式非法：{obj.get('asset')!r}"
    return obj, ""


def _encode_section(fourcc: str, value: Any, num_points: int) -> tuple[int, bytes, bytes]:
    """返回 (codec, raw_bytes, stored_bytes)。"""
    spec = SECTION_SPEC[fourcc]
    _name, dtype, k = spec

    if dtype is None:
        raw = value if isinstance(value, (bytes, bytearray)) else str(value).encode("utf-8")
        raw = bytes(raw)
    else:
        arr = np.asarray(value)
        if fourcc == "CHNK":
            raw = np.ascontiguousarray(arr.astype(dtype)).tobytes()
        else:
            if arr.ndim == 1:
                arr = arr.reshape(-1, 1)
            if arr.shape[0] != num_points:
                raise FourDGSFormatError(
                    f"section {fourcc} 点数不符：{arr.shape[0]} != header.num_points={num_points}"
                )
            if arr.shape[1] != k and fourcc != "SH0C" and fourcc != "SHAM":
                raise FourDGSFormatError(
                    f"section {fourcc} 列数不符：{arr.shape[1]} != {k}"
                )
            raw = np.ascontiguousarray(arr.astype(dtype)).tobytes()

    # 压缩策略：只有省下 >5% 才压缩，避免小 section 反膨胀
    packed = zlib.compress(raw, 6)
    if len(packed) < len(raw) * 0.95:
        return CODEC_DEFLATE, raw, packed
    return CODEC_RAW, raw, raw


def encode(
    sections: dict[str, Any],
    *,
    num_points: int | None = None,
    sh_degree: int = 0,
    start_time: float = 0.0,
    duration: float = 0.0,
    align_log2: int = DEFAULT_ALIGN_LOG2,
    brand: str | None = BRAND_ID,
    brand_asset: str | None = None,
    brand_payload: bytes | None = None,
) -> bytes:
    """把 {fourcc: array|bytes} 打包成 .4dgs 字节串。

    num_points 缺省时从 POS0 推断。

    `brand`：品牌指纹，默认写入（`None` 表示不加 `BRND`）。水印必须与内容绑定，
    所以这里分两趟：先把其余 section 编码出来拿到各自的 crc32，算出 `bind`，
    再把 `BRND` 插进规范位置。顺序由 `SECTION_SPEC` 的次序决定，与是否加水印无关。

    `brand_payload`：**底层逃生口，只给验收脚本构造畸形载荷用**。给定时原样写入，
    不再计算 `bind`，因此 bind 可能失配。生产路径一律走 `brand=`。
    """
    sections = dict(sections)
    if brand_payload is not None and brand is None:
        raise FourDGSFormatError("brand_payload 与 brand=None 冲突（有载荷就必须置 HAS_BRAND）")
    if (brand is not None or brand_payload is not None) and "BRND" in sections:
        raise FourDGSFormatError(
            "BRND 由 brand= / brand_payload= 参数生成（需要先知道其它 section 的 crc32），"
            "不能在 sections 里直接传入"
        )
    unknown = [cc for cc in sections if cc not in SECTION_SPEC]
    if unknown:
        raise FourDGSFormatError(f"未知 section：{unknown}（规范外 section 必须先在 SECTION_SPEC 登记）")

    missing = [cc for cc in REQUIRED_FOURCC if cc not in sections]
    if missing:
        raise FourDGSFormatError(f"缺少必需 section：{missing}")

    if num_points is None:
        num_points = int(np.asarray(sections["POS0"]).shape[0])

    # 逐点 section 的列数必须与 sh_degree 相符
    if "SH0C" in sections:
        cols = int(np.asarray(sections["SH0C"]).reshape(num_points, -1).shape[1])
        expect = 3 * (sh_degree + 1) ** 2
        if cols != expect:
            raise FourDGSFormatError(
                f"SH0C 列数 {cols} 与 sh_degree={sh_degree} 不匹配（期望 {expect}）"
            )

    flags = 0
    if all(cc in sections for cc in DYNAMIC_FOURCC):
        flags |= FLAG_HAS_MOTION
    elif any(cc in sections for cc in DYNAMIC_FOURCC):
        raise FourDGSFormatError("MOTN/MUT0/SGMT 必须同时存在（时间通道是三元组语义）")
    if "TLIN" in sections:
        flags |= FLAG_HAS_TIMELINE
    if "CAMT" in sections:
        flags |= FLAG_HAS_CAMERA
    if "CHNK" in sections:
        flags |= FLAG_HAS_INDEX
    if "SPZ4" in sections:
        flags |= FLAG_HAS_SPZ_BLOB
    if "SHAM" in sections:
        flags |= FLAG_HAS_COLOR_AMP
    if brand is not None or brand_payload is not None:
        flags |= FLAG_HAS_BRAND

    # 固定规范顺序写出，保证同一输入 → 同一字节串（可重现构建）
    order = [cc for cc in SECTION_SPEC if cc in sections]

    # --- 第一趟：编码非 BRND section，收集 (fourcc, crc32) ---
    prepared: list[tuple[str, int, bytes, bytes]] = []  # (fourcc, codec, raw, stored)
    for fourcc in order:
        codec, raw, stored = _encode_section(fourcc, sections[fourcc], num_points)
        prepared.append((fourcc, codec, raw, stored))
    crc_of = {cc: zlib.crc32(st) & 0xFFFFFFFF for cc, _c, _r, st in prepared}

    # --- 第二趟：算 bind，编码 BRND，插回规范位置 ---
    if brand_payload is not None:
        payload = brand_payload
    elif brand is not None:
        bind = content_bind([(cc, crc_of[cc]) for cc, _c, _r, _s in prepared])
        payload = make_brand_payload(brand=brand, bind=bind, asset=brand_asset)
    else:
        payload = None
    if payload is not None:
        codec, raw, stored = _encode_section("BRND", payload, num_points)
        prepared.append(("BRND", codec, raw, stored))

    # --- 第三趟：按规范顺序排定偏移（BRND 在 SECTION_SPEC 里的位置决定它的次序）---
    rank = {cc: i for i, cc in enumerate(SECTION_SPEC)}
    prepared.sort(key=lambda t: rank[t[0]])

    encoded: list[tuple[TocEntry, bytes]] = []
    cursor = HEADER_SIZE + TOC_ENTRY_SIZE * len(prepared)
    align = 1 << align_log2
    for fourcc, codec, raw, stored in prepared:
        cursor = _align_up(cursor, align)
        encoded.append(
            (
                TocEntry(
                    fourcc=fourcc,
                    codec=codec,
                    raw_size=len(raw),
                    stored_size=len(stored),
                    data_offset=cursor,
                    crc32=zlib.crc32(stored) & 0xFFFFFFFF,
                ),
                stored,
            )
        )
        cursor += len(stored)

    header = Header(
        flags=flags,
        num_points=num_points,
        sh_degree=sh_degree,
        pos_encoding=0,
        time_encoding=0,
        align_log2=align_log2,
        start_time=float(start_time),
        duration=float(duration),
        section_count=len(prepared),
        toc_offset=HEADER_SIZE,
    )

    out = bytearray(cursor)
    out[0:HEADER_SIZE] = header.pack()
    for i, (entry, _stored) in enumerate(encoded):
        out[HEADER_SIZE + i * TOC_ENTRY_SIZE: HEADER_SIZE + (i + 1) * TOC_ENTRY_SIZE] = entry.pack()
    for entry, stored in encoded:
        out[entry.data_offset: entry.data_offset + len(stored)] = stored
    return bytes(out)


# ---------------------------------------------------------------------------
# 解码
# ---------------------------------------------------------------------------


def decode(data: bytes, *, verify_crc: bool = True) -> Container:
    header = Header.unpack(data)
    if header.toc_offset + header.section_count * TOC_ENTRY_SIZE > len(data):
        raise FourDGSFormatError(
            f"TOC 越界：toc_offset={header.toc_offset} + {header.section_count}×{TOC_ENTRY_SIZE}"
            f" > 文件长度 {len(data)}"
        )

    toc: list[TocEntry] = []
    for i in range(header.section_count):
        entry = TocEntry.unpack(data, header.toc_offset + i * TOC_ENTRY_SIZE)
        if entry.fourcc not in SECTION_SPEC:
            raise FourDGSFormatError(f"未知 section fourcc：{entry.fourcc!r}（v0.1 严格拒绝）")
        if entry.codec not in (CODEC_RAW, CODEC_DEFLATE):
            raise FourDGSFormatError(
                f"section {entry.fourcc} 使用了未实现的 codec={entry.codec}（支持 0=raw/1=deflate）"
            )
        if entry.data_offset + entry.stored_size > len(data):
            raise FourDGSFormatError(
                f"section {entry.fourcc} 数据越界：offset={entry.data_offset} + {entry.stored_size}"
                f" > {len(data)}（文件被截断？）"
            )
        toc.append(entry)

    sections: dict[str, Any] = {}
    for entry in toc:
        stored = data[entry.data_offset: entry.data_offset + entry.stored_size]
        if verify_crc:
            actual = zlib.crc32(stored) & 0xFFFFFFFF
            if actual != entry.crc32:
                raise FourDGSFormatError(
                    f"section {entry.fourcc} CRC 校验失败：文件内 {entry.crc32:#010x} != 实算 {actual:#010x}"
                )
        raw = zlib.decompress(stored) if entry.codec == CODEC_DEFLATE else stored
        if len(raw) != entry.raw_size:
            raise FourDGSFormatError(
                f"section {entry.fourcc} 解压后长度 {len(raw)} != TOC 记录 {entry.raw_size}"
            )

        _name, dtype, k = SECTION_SPEC[entry.fourcc]
        if dtype is None:
            sections[entry.fourcc] = raw
            continue

        arr = np.frombuffer(raw, dtype=dtype)
        if entry.fourcc == "CHNK":
            if arr.size % 4:
                raise FourDGSFormatError(f"CHNK 长度 {arr.size} 不是 4 的倍数")
            sections[entry.fourcc] = arr.reshape(-1, 4).copy()
            continue
        if entry.fourcc in ("SH0C", "SHAM"):
            cols = 3 * (header.sh_degree + 1) ** 2
        else:
            cols = k
        if arr.size % cols:
            raise FourDGSFormatError(
                f"section {entry.fourcc} 元素数 {arr.size} 无法整除列数 {cols}"
            )
        got_points = arr.size // cols
        if got_points != header.num_points:
            raise FourDGSFormatError(
                f"section {entry.fourcc} 点数 {got_points} != header.num_points {header.num_points}"
            )
        sections[entry.fourcc] = arr.reshape(got_points, cols).copy()

    # 语义一致性：flags 与 section 必须互相印证（双向，不能只查一边）
    any_motion = any(cc in sections for cc in DYNAMIC_FOURCC)
    all_motion = all(cc in sections for cc in DYNAMIC_FOURCC)
    if any_motion and not all_motion:
        raise FourDGSFormatError("MOTN/MUT0/SGMT 必须同时存在（时间通道是三元组语义）")
    if all_motion and not (header.flags & FLAG_HAS_MOTION):
        raise FourDGSFormatError("存在时间通道 section 但 header.flags 未置 FLAG_HAS_MOTION")
    if header.flags & FLAG_HAS_MOTION and not all_motion:
        raise FourDGSFormatError(f"flags 声明有运动通道，但缺少 section："
                                 f"{[cc for cc in DYNAMIC_FOURCC if cc not in sections]}")
    if "SH0C" not in sections:
        raise FourDGSFormatError("缺少必需 section：SH0C")

    # 品牌水印：形式非法 / 绑定失配 / flag 不一致都**不抛异常**，只报告（规范 §5.3.3）。
    # 硬拒会变成拒绝服务手段：任何人塞一个坏 BRND 就能让文件无法播放。
    brand_obj: dict[str, Any] | None = None
    brand_err = ""
    bind_actual = ""
    bind_ok = True
    if "BRND" in sections:
        brand_obj, brand_err = parse_brand_payload(sections["BRND"])
        bind_actual = content_bind(toc)
        bind_ok = brand_obj is not None and brand_obj.get("bind") == bind_actual
        if not (header.flags & FLAG_HAS_BRAND):
            brand_err = brand_err or "存在 BRND 但 header.flags 未置 FLAG_HAS_BRAND"
    elif header.flags & FLAG_HAS_BRAND:
        brand_err = "flags 声明 HAS_BRAND 但缺少 BRND section"

    return Container(
        header=header,
        sections=sections,
        toc=toc,
        brand=brand_obj,
        brand_error=brand_err,
        brand_binding_ok=bind_ok,
        brand_bind_actual=bind_actual,
    )


# ---------------------------------------------------------------------------
# 与引擎契约的桥接：motion.bin（每点 3×u32 = 12 B）
# ---------------------------------------------------------------------------


def to_motion_bin(sections: dict[str, Any]) -> bytes:
    """把时间通道重组成引擎 motion.bin 的**字节完全相同**布局。

    契约（与 `shaders/preprocess.wgsl` 逐字对应）：
        word0 = pack2x16(motion.x, motion.y)
        word1 = pack2x16(motion.z, muT)
        word2 = pack2x16(sigmaT, 0)

    pack2x16 = 低位 half 在前（x86/WebGPU 小端一致）。
    """
    miss = [cc for cc in DYNAMIC_FOURCC if cc not in sections]
    if miss:
        raise FourDGSFormatError(f"缺少时间通道 section：{miss}")

    motion = np.asarray(sections["MOTN"], dtype=np.float16).reshape(-1, 3)
    mu_t = np.asarray(sections["MUT0"], dtype=np.float16).reshape(-1)
    sigma_t = np.asarray(sections["SGMT"], dtype=np.float16).reshape(-1)
    n = motion.shape[0]
    if mu_t.size != n or sigma_t.size != n:
        raise FourDGSFormatError("时间通道各 section 点数不一致")

    words = np.empty((n, 3), dtype=np.uint32)
    words[:, 0] = motion[:, 0:2].copy().view(np.uint32).reshape(n)
    mz_mu = np.empty((n, 2), dtype=np.float16)
    mz_mu[:, 0] = motion[:, 2]
    mz_mu[:, 1] = mu_t
    words[:, 1] = mz_mu.view(np.uint32).reshape(n)
    st_pad = np.zeros((n, 2), dtype=np.float16)
    st_pad[:, 0] = sigma_t
    words[:, 2] = st_pad.view(np.uint32).reshape(n)
    return words.tobytes()


# ---------------------------------------------------------------------------
# 从现有流水线产物打包（ONNX 静态基准 + motion.bin → .4dgs）
# ---------------------------------------------------------------------------


def sections_from_pipeline(onnx_path: str, motion_path: str | None = None) -> tuple[dict[str, Any], dict]:
    """把 native4d 流水线的两件产物合成一套 section。

    静态属性取 ONNX initializer（POS0/COV6/OP0/COLOR 为 f32 原值），
    时间通道优先取 motion.bin（保证与引擎字节一致），否则从 ONNX 的
    MUT/INV_SIGMA2/MOTION 反算。
    """
    import onnx
    from onnx import numpy_helper

    model = onnx.load(onnx_path)
    init = {i.name: numpy_helper.to_array(i) for i in model.graph.initializer}
    need = ["POS0", "COV6", "OP0", "COLOR"]
    missing = [k for k in need if k not in init]
    if missing:
        raise FourDGSFormatError(f"ONNX 缺少 initializer：{missing}")

    color = np.asarray(init["COLOR"], dtype=np.float32)
    cols_nonzero = int(np.count_nonzero(np.abs(color).sum(axis=0)))
    if cols_nonzero <= 3:
        sh_degree = 0
        color = color[:, :3]
    elif cols_nonzero <= 12:
        sh_degree = 1
        color = color[:, :12]
    else:
        sh_degree = int(round((cols_nonzero / 3) ** 0.5)) - 1
        color = color[:, : 3 * (sh_degree + 1) ** 2]

    sections: dict[str, Any] = {
        "POS0": np.asarray(init["POS0"], dtype=np.float32),
        "COV6": np.asarray(init["COV6"], dtype=np.float32),
        "OPAC": np.asarray(init["OP0"], dtype=np.float32).reshape(-1),
        "SH0C": color.astype(np.float16),
    }

    amp = init.get("COLOR_AMP")
    if amp is not None and np.any(amp[:, : color.shape[1]] != 0):
        sections["SHAM"] = np.asarray(amp[:, : color.shape[1]], dtype=np.float16)

    n = sections["POS0"].shape[0]

    if motion_path:
        raw = np.fromfile(motion_path, dtype=np.uint32).reshape(-1, 3)
        if raw.shape[0] != n:
            raise FourDGSFormatError(
                f"motion.bin 点数 {raw.shape[0]} != ONNX 点数 {n}"
            )
        w0 = raw[:, 0].copy().view(np.float16).reshape(n, 2)
        w1 = raw[:, 1].copy().view(np.float16).reshape(n, 2)
        w2 = raw[:, 2].copy().view(np.float16).reshape(n, 2)
        sections["MOTN"] = np.stack([w0[:, 0], w0[:, 1], w1[:, 0]], axis=1)
        sections["MUT0"] = w1[:, 1].copy()
        sections["SGMT"] = w2[:, 0].copy()
    else:
        motion = np.asarray(init["MOTION"], dtype=np.float32)
        mu_t = np.asarray(init["MUT"], dtype=np.float32).reshape(-1)
        inv_sigma2 = np.asarray(init["INV_SIGMA2"], dtype=np.float32).reshape(-1)
        with np.errstate(divide="ignore"):
            sigma_t = np.where(inv_sigma2 > 0, 1.0 / np.sqrt(np.maximum(inv_sigma2, 1e-30)), 0.0)
        sections["MOTN"] = motion.astype(np.float16)
        sections["MUT0"] = mu_t.astype(np.float16)
        sections["SGMT"] = sigma_t.astype(np.float16)

        # 陷阱：降级基线 ONNX 的 INV_SIGMA2 可能已被 sigma clamp 钳制
        # （实测 native4d-wedding 的 INV_SIGMA2 中位数正好等于上界 50，
        #  对应 σT≥0.141，而 motion.bin 里的原始 σT 中位是 0.045 —— 门控宽 3 倍以上，
        #  画面会退化成"几乎静止的云"）。
        # 判据：取值恰好落在 min/max 上的比例 > 30% → 高度可疑，必须显式告警。
        lo, hi = float(inv_sigma2.min()), float(inv_sigma2.max())
        at_bounds = np.count_nonzero((inv_sigma2 == lo) | (inv_sigma2 == hi))
        frac = at_bounds / max(1, inv_sigma2.size)
        if frac > 0.3 and lo != hi:
            print(
                f"[warn] INV_SIGMA2 有 {frac:.1%} 的取值精确落在 [{lo:g}, {hi:g}] 两端，"
                f"极可能是被钳制过的降级基线；由此反算的 σT∈[{sigma_t.min():.4f}, {sigma_t.max():.4f}]"
                " 不代表真实时间窗。若该资产另有 motion.bin，请用 --motion 传入。",
                file=sys.stderr,
            )

    ctx = {
        "num_points": n,
        "sh_degree": sh_degree,
        "start_time": float(np.asarray(init.get("T_START", [0.0])).reshape(-1)[0]),
        "duration": float(np.asarray(init.get("T_SPAN", [0.0])).reshape(-1)[0]),
        "source_onnx": onnx_path,
        "source_motion": motion_path,
    }
    return sections, ctx


# ---------------------------------------------------------------------------
# 摘要（供跨语言对照用）
# ---------------------------------------------------------------------------


def summarize(data: bytes) -> dict:
    """产出与实现无关的确定性摘要，供 Python / TypeScript 双实现比对。"""
    import hashlib

    c = decode(data)
    s = c.sections
    motion_words = to_motion_bin(s)
    summary = {
        "version": f"{c.header.version_major}.{c.header.version_minor}",
        "flags": c.header.flags,
        "num_points": c.header.num_points,
        "sh_degree": c.header.sh_degree,
        "start_time": round(c.header.start_time, 6),
        "duration": round(c.header.duration, 6),
        "sections": [
            {
                "fourcc": e.fourcc,
                "codec": e.codec,
                "raw_size": e.raw_size,
                "stored_size": e.stored_size,
                "data_offset": e.data_offset,
                "crc32": f"{e.crc32:#010x}",
            }
            for e in c.toc
        ],
        "sha256": {
            "file": hashlib.sha256(data).hexdigest(),
            "motion_bin": hashlib.sha256(motion_words).hexdigest(),
            "pos0": hashlib.sha256(np.ascontiguousarray(s["POS0"], dtype="<f4").tobytes()).hexdigest(),
            "opac": hashlib.sha256(np.ascontiguousarray(s["OPAC"], dtype="<f4").tobytes()).hexdigest(),
            "sh": hashlib.sha256(np.ascontiguousarray(s["SH0C"], dtype="<f2").tobytes()).hexdigest(),
        },
    }
    # 浮点不变量：跨语言实现必须给出完全相同的和/极值（float64 累加有确定性）
    summary["invariants"] = {
        "pos0_sum": [round(float(np.sum(s["POS0"][:, i], dtype=np.float64)), 4) for i in range(3)],
        "opac_sum": round(float(np.sum(s["OPAC"], dtype=np.float64)), 4),
        "motion_absmax": round(float(np.max(np.abs(s["MOTN"].astype(np.float32)))), 6),
        "mu_t_minmax": [round(float(s["MUT0"].min()), 6), round(float(s["MUT0"].max()), 6)],
        "sigma_t_median": round(float(np.median(s["SGMT"].astype(np.float32))), 6),
        "sh_cols": int(s["SH0C"].shape[1]),
    }
    return summary


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def _cmd_pack(args: list[str]) -> int:
    import argparse

    p = argparse.ArgumentParser(prog="4dgs_ref.py pack")
    p.add_argument("--onnx", required=True)
    p.add_argument("--motion", default=None)
    p.add_argument("-o", "--out", required=True)
    p.add_argument("--timeline-json", default=None, help="额外 timeline JSON 文件")
    p.add_argument("--camera-json", default=None, help="额外 camera tracks JSON 文件")
    p.add_argument("--static-only", action="store_true",
                   help="不写时间通道（产出 3D 降级容器，供只有静态属性的来源使用）")
    p.add_argument("--brand", default=BRAND_ID,
                   help=f"品牌指纹（32 位小写十六进制，默认 {BRAND_ID}）")
    p.add_argument("--no-brand", action="store_true", help="不写 BRND section")
    p.add_argument("--brand-asset", default=None, help="可选的资产 id（确定性，勿用时间戳）")
    a = p.parse_args(args)

    sections, ctx = sections_from_pipeline(a.onnx, a.motion)
    if a.static_only:
        for cc in DYNAMIC_FOURCC:
            sections.pop(cc, None)
    if a.timeline_json:
        with open(a.timeline_json, "rb") as f:
            sections["TLIN"] = f.read()
    if a.camera_json:
        with open(a.camera_json, "rb") as f:
            sections["CAMT"] = f.read()
    blob = encode(
        sections,
        num_points=ctx["num_points"],
        sh_degree=ctx["sh_degree"],
        start_time=ctx["start_time"],
        duration=ctx["duration"],
        brand=None if a.no_brand else a.brand,
        brand_asset=a.brand_asset,
    )
    with open(a.out, "wb") as f:
        f.write(blob)
    c = decode(blob)
    mark = "无水印" if c.brand is None else f"brand={c.brand['brand'][:8]}… bind={c.brand['bind']}"
    print(f"[pack] {a.out}  {len(blob)/1e6:.2f} MB · {ctx['num_points']} 点 · "
          f"sh_degree={ctx['sh_degree']} · {mark}")
    return 0


def _cmd_unpack(args: list[str]) -> int:
    import argparse
    import os

    p = argparse.ArgumentParser(prog="4dgs_ref.py unpack")
    p.add_argument("inp")
    p.add_argument("-o", "--out", required=True, help="输出 .npz")
    a = p.parse_args(args)
    with open(a.inp, "rb") as f:
        c = decode(f.read())
    out = {}
    for fourcc, val in c.sections.items():
        name = SECTION_SPEC[fourcc][0]
        out[name] = val if isinstance(val, np.ndarray) else np.frombuffer(val, dtype=np.uint8)
    np.savez_compressed(a.out, **out)
    print(f"[unpack] {a.out} · {list(out)}")
    return 0


def _cmd_motionbin(args: list[str]) -> int:
    import argparse

    p = argparse.ArgumentParser(prog="4dgs_ref.py motionbin")
    p.add_argument("inp")
    p.add_argument("out")
    a = p.parse_args(args)
    with open(a.inp, "rb") as f:
        c = decode(f.read())
    blob = to_motion_bin(c.sections)
    with open(a.out, "wb") as f:
        f.write(blob)
    print(f"[motionbin] {a.out}  {len(blob)} B = {len(blob)//12} 点 × 12 B")
    return 0


def _cmd_dump(args: list[str]) -> int:
    import argparse

    p = argparse.ArgumentParser(prog="4dgs_ref.py dump")
    p.add_argument("inp")
    p.add_argument("--json", default=None)
    a = p.parse_args(args)
    with open(a.inp, "rb") as f:
        s = summarize(f.read())
    text = json.dumps(s, ensure_ascii=False, indent=2)
    if a.json:
        with open(a.json, "w", encoding="utf-8") as f:
            f.write(text)
        print(f"[dump] {a.json}")
    else:
        print(text)
    return 0


def _cmd_verify(args: list[str]) -> int:
    import argparse

    p = argparse.ArgumentParser(prog="4dgs_ref.py verify")
    p.add_argument("inp")
    p.add_argument("--expect-brand", default=None,
                   help="同时断言品牌指纹（不符则退出码 1）")
    a = p.parse_args(args)
    with open(a.inp, "rb") as f:
        data = f.read()
    c = decode(data)
    print(f"[ok] {a.inp}: v{c.header.version_major}.{c.header.version_minor} · "
          f"{c.header.num_points} 点 · {len(c.toc)} sections · {len(data)/1e6:.2f} MB")
    for e in c.toc:
        print(f"   {e.fourcc}  codec={e.codec}  raw={e.raw_size/1e6:.2f}MB  stored={e.stored_size/1e6:.2f}MB"
              f"  @{e.data_offset}  crc={e.crc32:#010x}")

    rc = 0
    if c.brand is not None:
        ok = "✔" if c.brand_binding_ok else "✘"
        print(f"   BRND  brand={c.brand['brand']}  product={c.brand['product']}  "
              f"bind={c.brand['bind']} {ok}")
        if not c.brand_binding_ok:
            print(f"   [WARN] 水印绑定失配：文件内 bind={c.brand['bind']}，实算 {c.brand_bind_actual}"
                  f"（内容被改动或水印是从别的文件搬来的）")
            rc = 1
        if c.brand_error:
            print(f"   [WARN] {c.brand_error}")
            rc = 1
        if a.expect_brand and c.brand["brand"] != a.expect_brand:
            print(f"   [FAIL] 品牌指纹不符：期望 {a.expect_brand}，实际 {c.brand['brand']}")
            rc = 1
    else:
        print(f"   BRND  无水印{('（' + c.brand_error + '）') if c.brand_error else ''}")
        if a.expect_brand:
            print(f"   [FAIL] 期望品牌 {a.expect_brand}，但文件无水印")
            rc = 1
    return rc


def _cmd_brand(args: list[str]) -> int:
    """打印 / 校验品牌水印，供外部脚本做溯源比对。"""
    import argparse

    p = argparse.ArgumentParser(prog="4dgs_ref.py brand")
    p.add_argument("inp")
    p.add_argument("--expect", default=None, help="断言品牌指纹，不符则退出码 1")
    p.add_argument("--json", action="store_true", help="输出 JSON（给流水线用）")
    a = p.parse_args(args)
    with open(a.inp, "rb") as f:
        c = decode(f.read())
    info = {
        "file": a.inp,
        "brand": c.brand["brand"] if c.brand else None,
        "product": c.brand["product"] if c.brand else None,
        "spec": c.brand["spec"] if c.brand else None,
        "asset": c.brand.get("asset") if c.brand else None,
        "bind": c.brand["bind"] if c.brand else None,
        "bind_actual": c.brand_bind_actual,
        "binding_ok": c.brand_binding_ok,
        "error": c.brand_error,
    }
    if a.json:
        print(json.dumps(info, ensure_ascii=False, indent=2))
    else:
        print(f"{a.inp}: brand={info['brand']} bind={info['bind']} "
              f"binding_ok={info['binding_ok']}" + (f" error={info['error']}" if info["error"] else ""))
    if a.expect is not None:
        if info["brand"] != a.expect:
            print(f"[FAIL] 品牌不符：期望 {a.expect}，实际 {info['brand']}", file=sys.stderr)
            return 1
    return 0 if (info["binding_ok"] and info["brand"] is not None) else 1


def main(argv: list[str]) -> int:
    if not argv or argv[0] in ("-h", "--help"):
        print(__doc__)
        return 0
    cmd, rest = argv[0], argv[1:]
    table = {
        "pack": _cmd_pack,
        "unpack": _cmd_unpack,
        "motionbin": _cmd_motionbin,
        "dump": _cmd_dump,
        "verify": _cmd_verify,
        "brand": _cmd_brand,
    }
    if cmd not in table:
        print(f"未知子命令：{cmd}（可用：{', '.join(table)}）", file=sys.stderr)
        return 2
    return table[cmd](rest)


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
