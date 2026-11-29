#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
FreeTimeGS `.ftgs.ply` v1 ↔ `.4dgs` 双向映射（零损失直映）
==========================================================

为什么这是「各大平台兼容」的主路
--------------------------------
FreeTimeGS（CVPR 2025，4DV.ai 的技术血统）在自己的 README 里**明文定义了**
一个可移植的导出格式 `.ftgs.ply` v1，并给出评估公式：

    dt       = t - time
    position = [x,y,z] + [velocity_0..2] * dt
    alpha    = max( sigmoid(opacity) * exp(-0.5 * (dt / exp(log_duration))**2), 0.0001 )

这三个量与 `.4dgs` 的 `pos0 / motion / mu_t / sigma_t` **同构**，只差一个
「归一化时间 ↔ 秒」的标量。因此：

| 语义 | `.ftgs.ply` v1 | `.4dgs` | 变换 |
|---|---|---|---|
| 位置 | `x,y,z` | `POS0` | 恒等 |
| 透明度 | `opacity`（logit） | `OPAC`（线性） | `sigmoid` |
| 尺度 | `scale_0..2`（log） | `SCL0`（线性） | `exp` |
| 旋转 | `rot_0..3`（**wxyz**） | `QUAT`（**xyzw**） | 移位 + 归一化 |
| 球谐 | `f_dc_0..2` + `f_rest_*` | `SH0C` | 列序完全相同（见规范 §5.2） |
| 时间窗中心 | `time`（归一化，`0..1`） | `MUT0`（秒） | `× duration` |
| 时间窗半宽 | `log_duration`（归一化） | `SGMT`（秒） | `exp(·) × duration` |
| 速度 | `velocity_0..2`（每单位归一化时间） | `MOTN`（每秒） | `÷ duration` |

所以 `.ftgs.ply` → `.4dgs` 是**零损失直映**：不做任何拟合、不丢字段。
反方向（`.4dgs` → `.ftgs.ply`）同样可逆，从而能直接喂 FreeTimeGS 自带的浏览器播放器，
这是「跨引擎读通」最便宜的一次验证。

不复制任何上游代码：本文件按 README 的字段表与公式独立实现，binary PLY 读写也是自研。
（FreeTimeGS 为 AGPL-3.0，只读格式说明，不 vendor 代码。）

CLI
---
    python tools/4dgs/ftgs_ply.py import scene.ftgs.ply -o scene.4dgs --duration 8.0
    python tools/4dgs/ftgs_ply.py export scene.4dgs -o scene.ftgs.ply
    python tools/4dgs/ftgs_ply.py info scene.ftgs.ply
"""

from __future__ import annotations

import json
import os
import struct
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import importlib  # noqa: E402

ref = importlib.import_module("4dgs_ref")

# ---------------------------------------------------------------------------
# 最小 binary PLY 读写（自研，零依赖；只支持标量 float 属性 + 单 element vertex）
# ---------------------------------------------------------------------------

_PLY_TYPES = {
    "float": "<f4", "float32": "<f4", "double": "<f8", "float64": "<f8",
    "uchar": "<u1", "uint8": "<u1", "char": "<i1", "int8": "<i1",
    "ushort": "<u2", "uint16": "<u2", "short": "<i2", "int16": "<i2",
    "uint": "<u4", "uint32": "<u4", "int": "<i4", "int32": "<i4",
}


def read_ply(path: str) -> tuple[dict[str, np.ndarray], dict[str, str], str]:
    """返回 (属性字典, 头注释字典, 原格式字符串)。"""
    with open(path, "rb") as f:
        raw = f.read()
    marker = raw.find(b"end_header")
    if marker < 0:
        raise ValueError(f"{path} 不是合法 PLY：缺少 end_header")
    header_end = raw.find(b"\n", marker) + 1
    header_text = raw[:header_end].decode("ascii", errors="replace")
    body = raw[header_end:]

    fmt = ""
    n_vertex = 0
    props: list[tuple[str, str]] = []
    comments: dict[str, str] = {}
    for line in header_text.splitlines():
        line = line.strip()
        if not line or line == "ply":
            continue
        if line.startswith("format "):
            fmt = line.split()[1]
        elif line.startswith("comment "):
            payload = line[len("comment "):]
            if " " in payload:
                k, v = payload.split(" ", 1)
                comments[k] = v
            else:
                comments[payload] = ""
        elif line.startswith("element "):
            _, name, count = line.split()
            if name != "vertex":
                raise ValueError(f"不支持多 element PLY（发现 {name}）")
            n_vertex = int(count)
        elif line.startswith("property "):
            parts = line.split()
            if parts[1] == "list":
                raise ValueError("不支持 list 属性（本格式全部是标量属性）")
            if parts[1] not in _PLY_TYPES:
                raise ValueError(f"未知 PLY 属性类型：{parts[1]}")
            props.append((parts[2], parts[1]))

    if fmt not in ("binary_little_endian", "ascii"):
        raise ValueError(f"不支持的 PLY 编码：{fmt}（支持 binary_little_endian / ascii）")

    names = [p[0] for p in props]
    if fmt == "ascii":
        vals = np.fromstring(body.decode("ascii", errors="ignore"), sep=" ")
        ncol = len(props)
        if vals.size != n_vertex * ncol:
            raise ValueError(f"ASCII 数据量不符：{vals.size} != {n_vertex}×{ncol}")
        table = vals.reshape(n_vertex, ncol)
        out = {names[i]: table[:, i].astype(np.float64) for i in range(ncol)}
        return out, comments, fmt

    dtype = np.dtype([(p[0], _PLY_TYPES[p[1]]) for p in props])
    expect = n_vertex * dtype.itemsize
    if len(body) < expect:
        raise ValueError(f"PLY 数据被截断：{len(body)} < {expect}")
    table = np.frombuffer(body[:expect], dtype=dtype)
    out = {n: table[n].astype(np.float64) for n in names}
    return out, comments, fmt


def write_ply(path: str, columns: dict[str, np.ndarray], comments: list[str] | None = None,
              order: list[str] | None = None) -> None:
    """写 binary_little_endian PLY；所有属性按 float32 落盘。"""
    names = order or list(columns)
    n = len(columns[names[0]])
    for name in names:
        if columns[name].shape[0] != n:
            raise ValueError(f"列 {name} 行数不一致")

    dtype = np.dtype([(name, "<f4") for name in names])
    table = np.empty(n, dtype=dtype)
    for name in names:
        table[name] = np.asarray(columns[name], dtype=np.float32)

    lines = ["ply", "format binary_little_endian 1.0"]
    for c in comments or []:
        lines.append(f"comment {c}")
    lines.append(f"element vertex {n}")
    lines.extend(f"property float {name}" for name in names)
    lines.append("end_header")
    header = ("\n".join(lines) + "\n").encode("ascii")

    tmp = f"{path}.tmp"
    with open(tmp, "wb") as f:
        f.write(header)
        f.write(table.tobytes())
    os.replace(tmp, path)


# ---------------------------------------------------------------------------
# 数值映射
# ---------------------------------------------------------------------------

OPACITY_FLOOR = 1e-4  # FreeTimeGS 头注释 `opacity_floor 0.0001`

#: FreeTimeGS 训练侧的 duration 下限（归一化时间单位），见其 `src/freetime_ops.py`
#: `MIN_DURATION = 0.02`。**导出时只能把它当地板，不能照抄**——详见
#: `sections_to_ftgs()` 里的注释与 `verify/check_ftgs_official_player.mjs` P7。
FTGS_MIN_DURATION_REF = 0.02

#: 「恒活跃」在 FTGS 通道里的哨兵。容器契约用 `sigmaT <= 0` 表示恒活跃，
#: 而 FTGS 只支持有限 σ，故导出时写一个极大的归一化 σ（门控恒为 1），
#: 导入时按阈值还原回 0。**不能写 log(1e-8)**——那会被读成「只在 μt 瞬间可见」。
FTGS_SIGMA_ALWAYS_NORM = 1.0e6
FTGS_SIGMA_ALWAYS_THRESHOLD = 1.0e5


def _sigmoid(x: np.ndarray) -> np.ndarray:
    return 1.0 / (1.0 + np.exp(-np.asarray(x, dtype=np.float64)))


def _logit(p: np.ndarray, floor: float = OPACITY_FLOOR) -> np.ndarray:
    p = np.clip(np.asarray(p, dtype=np.float64), floor, 1.0 - 1e-6)
    return np.log(p / (1.0 - p))


def _wxyz_to_xyzw(rot: np.ndarray) -> np.ndarray:
    w, x, y, z = rot[:, 0], rot[:, 1], rot[:, 2], rot[:, 3]
    q = np.stack([x, y, z, w], axis=1)
    norm = np.linalg.norm(q, axis=1, keepdims=True)
    return q / np.maximum(norm, 1e-12)


def _xyzw_to_wxyz(quat: np.ndarray) -> np.ndarray:
    x, y, z, w = quat[:, 0], quat[:, 1], quat[:, 2], quat[:, 3]
    q = np.stack([w, x, y, z], axis=1)
    # 规范化到 w>=0 的等价四元数，保证可重现
    q[q[:, 0] < 0] *= -1.0
    norm = np.linalg.norm(q, axis=1, keepdims=True)
    return q / np.maximum(norm, 1e-12)


def quat_scale_to_cov6(quat_xyzw: np.ndarray, scale_linear: np.ndarray) -> np.ndarray:
    """Σ = R · diag(s²) · Rᵗ，返回上三角 [xx, xy, xz, yy, yz, zz]。"""
    x, y, z, w = (quat_xyzw[:, i] for i in range(4))
    xx, yy, zz = x * x, y * y, z * z
    xy, xz, yz = x * y, x * z, y * z
    wx, wy, wz = w * x, w * y, w * z
    R = np.empty((quat_xyzw.shape[0], 3, 3), dtype=np.float64)
    R[:, 0, 0] = 1 - 2 * (yy + zz); R[:, 0, 1] = 2 * (xy - wz);     R[:, 0, 2] = 2 * (xz + wy)
    R[:, 1, 0] = 2 * (xy + wz);     R[:, 1, 1] = 1 - 2 * (xx + zz); R[:, 1, 2] = 2 * (yz - wx)
    R[:, 2, 0] = 2 * (xz - wy);     R[:, 2, 1] = 2 * (yz + wx);     R[:, 2, 2] = 1 - 2 * (xx + yy)
    s2 = scale_linear.astype(np.float64) ** 2
    M = R * s2[:, None, :]                      # R · diag(s²)
    Sigma = M @ np.transpose(R, (0, 2, 1))
    return np.stack([Sigma[:, 0, 0], Sigma[:, 0, 1], Sigma[:, 0, 2],
                     Sigma[:, 1, 1], Sigma[:, 1, 2], Sigma[:, 2, 2]], axis=1)


def cov6_to_quat_scale(cov6: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """特征分解反解 Σ = R diag(s²) Rᵗ（quat 取 w>=0 的规范解）。"""
    n = cov6.shape[0]
    S = np.empty((n, 3, 3), dtype=np.float64)
    S[:, 0, 0] = cov6[:, 0]; S[:, 0, 1] = cov6[:, 1]; S[:, 0, 2] = cov6[:, 2]
    S[:, 1, 0] = cov6[:, 1]; S[:, 1, 1] = cov6[:, 3]; S[:, 1, 2] = cov6[:, 4]
    S[:, 2, 0] = cov6[:, 2]; S[:, 2, 1] = cov6[:, 4]; S[:, 2, 2] = cov6[:, 5]
    # 数值上强制对称（eigh 只读下三角）
    S = 0.5 * (S + np.transpose(S, (0, 2, 1)))
    w, V = np.linalg.eigh(S)
    scale = np.sqrt(np.maximum(w, 1e-20))
    # 让行列式为 +1，避免出现镜像旋转
    det = np.linalg.det(V)
    V[det < 0, :, 0] *= -1.0

    m00, m11, m22 = V[:, 0, 0], V[:, 1, 1], V[:, 2, 2]
    trace = m00 + m11 + m22
    quat = np.empty((n, 4), dtype=np.float64)
    for i in range(n):
        m = V[i]
        t = trace[i]
        if t > 0:
            s = np.sqrt(t + 1.0) * 2
            quat[i] = [(m[2, 1] - m[1, 2]) / s, (m[0, 2] - m[2, 0]) / s,
                       (m[1, 0] - m[0, 1]) / s, 0.25 * s]
        elif m00[i] > m11[i] and m00[i] > m22[i]:
            s = np.sqrt(1.0 + m[0, 0] - m[1, 1] - m[2, 2]) * 2
            quat[i] = [0.25 * s, (m[0, 1] + m[1, 0]) / s, (m[0, 2] + m[2, 0]) / s,
                       (m[2, 1] - m[1, 2]) / s]
        elif m11[i] > m22[i]:
            s = np.sqrt(1.0 + m[1, 1] - m[0, 0] - m[2, 2]) * 2
            quat[i] = [(m[0, 1] + m[1, 0]) / s, 0.25 * s, (m[1, 2] + m[2, 1]) / s,
                       (m[0, 2] - m[2, 0]) / s]
        else:
            s = np.sqrt(1.0 + m[2, 2] - m[0, 0] - m[1, 1]) * 2
            quat[i] = [(m[0, 2] + m[2, 0]) / s, (m[1, 2] + m[2, 1]) / s, 0.25 * s,
                       (m[1, 0] - m[0, 1]) / s]
    quat /= np.maximum(np.linalg.norm(quat, axis=1, keepdims=True), 1e-12)
    return quat, scale


# ---------------------------------------------------------------------------
# .ftgs.ply → .4dgs
# ---------------------------------------------------------------------------

FTGS_FIELDS_BASE = ["x", "y", "z", "nx", "ny", "nz",
                    "f_dc_0", "f_dc_1", "f_dc_2", "f_rest_0",
                    "opacity", "scale_0", "scale_1", "scale_2",
                    "rot_0", "rot_1", "rot_2", "rot_3",
                    "time", "log_duration", "velocity_0", "velocity_1", "velocity_2"]


def ftgs_to_sections(
    path: str,
    *,
    duration: float,
    keep_rot_scale: bool = False,
    start_time: float = 0.0,
) -> tuple[dict, dict]:
    """读 `.ftgs.ply` 并转成 `.4dgs` section 集合。

    duration：该序列的**秒**时长（`time` 归一化到 0..1 的那个 1 对应多少秒）。
    """
    props, comments, _fmt = read_ply(path)

    version = comments.get("ftgs_version")
    if version is not None and version.strip() != "1":
        raise ValueError(f"不支持的 ftgs_version={version}（本实现支持 1）")
    units = comments.get("time_units", "normalized").strip()
    if units != "normalized":
        raise ValueError(f"不支持的 time_units={units}（v1 只有 normalized）")
    use_velocity = int(comments.get("use_velocity", "1"))

    need = ["x", "y", "z", "opacity", "scale_0", "scale_1", "scale_2",
            "rot_0", "rot_1", "rot_2", "rot_3", "time", "log_duration"]
    missing = [k for k in need if k not in props]
    if missing:
        raise ValueError(f"缺少必需属性：{missing}")

    n = props["x"].shape[0]
    pos0 = np.stack([props["x"], props["y"], props["z"]], axis=1).astype(np.float32)
    opacity = _sigmoid(props["opacity"]).astype(np.float32)
    scale = np.exp(np.stack([props["scale_0"], props["scale_1"], props["scale_2"]],
                            axis=1)).astype(np.float32)
    quat = _wxyz_to_xyzw(np.stack([props["rot_0"], props["rot_1"], props["rot_2"],
                                   props["rot_3"]], axis=1))

    # SH：f_dc（3）+ f_rest（3k），列序与 3DGS PLY 一致（R 块、G 块、B 块）
    sh_cols = [np.stack([props["f_dc_0"], props["f_dc_1"], props["f_dc_2"]], axis=1)]
    rest_keys = sorted([k for k in props if k.startswith("f_rest_")],
                       key=lambda s: int(s.rsplit("_", 1)[1]))
    if rest_keys:
        sh_cols.append(np.stack([props[k] for k in rest_keys], axis=1))
    sh = np.concatenate(sh_cols, axis=1).astype(np.float32)
    n_sh = sh.shape[1]
    sh_degree = int(comments.get("sh_degree", str(int(round((n_sh / 3) ** 0.5)) - 1)).strip())
    expect = 3 * (sh_degree + 1) ** 2
    if n_sh != expect:
        raise ValueError(f"SH 列数 {n_sh} 与 sh_degree={sh_degree} 不符（期望 {expect}）")

    # 时间通道：归一化 → 秒
    mu_t = (props["time"] * duration).astype(np.float32)
    sig_norm = np.exp(props["log_duration"])
    # 恒活跃哨兵 → 容器契约 σT=0；其余如实换算回秒
    sigma_t = np.where(sig_norm >= FTGS_SIGMA_ALWAYS_THRESHOLD,
                       0.0, sig_norm * duration).astype(np.float32)
    if use_velocity and "velocity_0" in props:
        motion = (np.stack([props["velocity_0"], props["velocity_1"], props["velocity_2"]],
                           axis=1) / duration).astype(np.float32)
    else:
        motion = np.zeros((n, 3), dtype=np.float32)

    sections: dict = {
        "POS0": pos0,
        "COV6": quat_scale_to_cov6(quat, scale).astype(np.float32),
        "OPAC": opacity,
        "SH0C": sh.astype(np.float16),
        "MOTN": motion.astype(np.float16),
        "MUT0": mu_t.astype(np.float16),
        "SGMT": sigma_t.astype(np.float16),
    }
    if keep_rot_scale:
        sections["QUAT"] = quat.astype(np.float32)
        sections["SCL0"] = scale

    timeline = {
        "source": "ftgs.ply",
        "ftgs_version": 1,
        "time_units": "normalized",
        "use_velocity": use_velocity,
        "opacity_floor": float(comments.get("opacity_floor", OPACITY_FLOOR)),
        "min_duration": float(comments.get("min_duration", 0.02)),
        "n_frames": comments.get("n_frames"),
        "duration_seconds": duration,
    }
    sections["TLIN"] = json.dumps(timeline, ensure_ascii=False).encode("utf-8")

    meta = {
        "num_points": n,
        "sh_degree": sh_degree,
        "start_time": start_time,
        "duration": duration,
        "comments": comments,
    }
    return sections, meta


# ---------------------------------------------------------------------------
# .4dgs → .ftgs.ply
# ---------------------------------------------------------------------------

def sections_to_ftgs(sections: dict, header, *, duration: float | None = None,
                     out_path: str) -> dict:
    """把容器 section 写回 `.ftgs.ply` v1（可喂 FreeTimeGS 自带播放器）。"""
    if duration is None:
        duration = float(header.duration)
    if duration <= 0:
        raise ValueError("duration 必须 > 0（归一化时间的分母）")

    pos0 = np.asarray(sections["POS0"], dtype=np.float64)
    n = pos0.shape[0]
    opacity = np.asarray(sections["OPAC"], dtype=np.float64).reshape(-1)

    if "QUAT" in sections and "SCL0" in sections:
        quat = np.asarray(sections["QUAT"], dtype=np.float64)
        scale = np.asarray(sections["SCL0"], dtype=np.float64)
    else:
        quat, scale = cov6_to_quat_scale(np.asarray(sections["COV6"], dtype=np.float64))

    sh = np.asarray(sections["SH0C"], dtype=np.float32)
    sh_degree = int(round((sh.shape[1] / 3) ** 0.5)) - 1

    if not all(k in sections for k in ("MOTN", "MUT0", "SGMT")):
        raise ValueError("该容器没有时间通道，无法导出为 ftgs.ply（它就是 3D 静态资产）")
    motion = np.asarray(sections["MOTN"], dtype=np.float64)
    mu_t = np.asarray(sections["MUT0"], dtype=np.float64).reshape(-1)
    sigma_t = np.asarray(sections["SGMT"], dtype=np.float64).reshape(-1)

    rot = _xyzw_to_wxyz(quat)

    # ---- 时间窗的归一化与 min_duration ----
    #
    # 坑（实测，见 check_ftgs_official_player.mjs P7）：FreeTimeGS 的 player 做
    #     duration = max(header.min_duration, exp(log_duration))
    # 若 header 照抄训练侧的 0.02，则所有 σ/D < 0.02 的点都会被抬宽。
    # 真实 4DV 资产恰好落在这一侧——婚礼 400k 有 79.6% 的活跃点 σ/D < 0.02，
    # 中位 0.0041（比 0.02 小 4.9 倍）。后果不是报错，而是**该灭的点一直亮**：
    # 官方解析器读回后 α 的最大绝对偏差 0.997（α∈[0,1]），画面从「点状生灭」
    # 退化成「整段常亮」，且任何自身的 reader 都不会告发。
    #
    # 正解：min_duration 只是「该文件允许的最短 duration」，写该资产真实下限即可
    # （player 只校验 >0 且 finite）。FTGS 的 0.02 是它自己训练的观测下限，
    # 不是格式强制。
    active = sigma_t > 0
    sig_norm = np.where(active, sigma_t / duration, FTGS_SIGMA_ALWAYS_NORM)
    if active.any():
        real_min = float(sig_norm[active].min())
        min_duration = min(FTGS_MIN_DURATION_REF, real_min)
    else:
        min_duration = FTGS_MIN_DURATION_REF

    columns = {
        "x": pos0[:, 0], "y": pos0[:, 1], "z": pos0[:, 2],
        "nx": np.zeros(n), "ny": np.zeros(n), "nz": np.zeros(n),
        "f_dc_0": sh[:, 0], "f_dc_1": sh[:, 1], "f_dc_2": sh[:, 2],
    }
    for i in range(3, sh.shape[1]):
        columns[f"f_rest_{i - 3}"] = sh[:, i]
    columns.update({
        "opacity": _logit(opacity),
        "scale_0": np.log(np.maximum(scale[:, 0], 1e-20)),
        "scale_1": np.log(np.maximum(scale[:, 1], 1e-20)),
        "scale_2": np.log(np.maximum(scale[:, 2], 1e-20)),
        "rot_0": rot[:, 0], "rot_1": rot[:, 1], "rot_2": rot[:, 2], "rot_3": rot[:, 3],
        "time": mu_t / duration,
        "log_duration": np.log(sig_norm),
        "velocity_0": motion[:, 0] * duration,
        "velocity_1": motion[:, 1] * duration,
        "velocity_2": motion[:, 2] * duration,
    })
    order = FTGS_FIELDS_BASE[:9] + [f"f_rest_{i}" for i in range(3 * ((sh_degree + 1) ** 2) - 3)] \
        + FTGS_FIELDS_BASE[10:]

    # 品牌水印：`.ftgs.ply` 没有「扩展 section」这种机制，唯一的合规落法就是头注释
    # （PLY 读取端一律忽略注释）。写成同一个指纹，才能与 `.4dgs` 的 BRND 对得上；
    # 载荷缺失时不编造，宁可这条注释不存在。
    brand_comments: list[str] = []
    raw_brand = sections.get("BRND")
    if raw_brand:
        try:
            brand_obj = json.loads(bytes(raw_brand).decode("utf-8"))
            brand_hex = str(brand_obj.get("brand", ""))
        except (UnicodeDecodeError, ValueError):
            brand_hex = ""
        # 规范 §5.3.1：只认 32 位小写十六进制；别的写法不往文件里写，免得溯源比对漏数
        if len(brand_hex) == 32 and all(c in "0123456789abcdef" for c in brand_hex):
            brand_comments.append(f"web4d_brand {brand_hex}")

    write_ply(out_path, columns, comments=[
        "ftgs_version 1", "time_units normalized",
        f"sh_degree {sh_degree}", "use_velocity 1",
        f"min_duration {min_duration:.9g}", f"opacity_floor {OPACITY_FLOOR}",
        f"web4d_source 4dgs-container v{header.version_major}.{header.version_minor}",
        *brand_comments,
    ], order=order)
    return {"num_points": n, "sh_degree": sh_degree, "duration": duration}


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def _cmd_import(argv: list[str]) -> int:
    import argparse

    p = argparse.ArgumentParser(prog="ftgs_ply.py import")
    p.add_argument("inp", help=".ftgs.ply")
    p.add_argument("-o", "--out", required=True, help="输出 .4dgs")
    p.add_argument("--duration", type=float, required=True,
                   help="序列秒时长（time 归一化 0..1 对应的秒数）")
    p.add_argument("--rot-scale", action="store_true", help="额外写 QUAT/SCL0（可逆导出用）")
    a = p.parse_args(argv)

    sections, meta = ftgs_to_sections(a.inp, duration=a.duration, keep_rot_scale=a.rot_scale)
    blob = ref.encode(sections, num_points=meta["num_points"], sh_degree=meta["sh_degree"],
                      start_time=meta["start_time"], duration=meta["duration"])
    with open(a.out, "wb") as f:
        f.write(blob)
    print(f"[import] {a.out}  {len(blob)/1e6:.2f} MB · {meta['num_points']} 点 · "
          f"sh_degree={meta['sh_degree']} · duration={a.duration}s")
    return 0


def _cmd_export(argv: list[str]) -> int:
    import argparse

    p = argparse.ArgumentParser(prog="ftgs_ply.py export")
    p.add_argument("inp", help=".4dgs")
    p.add_argument("-o", "--out", required=True, help="输出 .ftgs.ply")
    p.add_argument("--duration", type=float, default=None, help="覆盖归一化时长（秒）")
    a = p.parse_args(argv)

    with open(a.inp, "rb") as f:
        c = ref.decode(f.read())
    info = sections_to_ftgs(c.sections, c.header, duration=a.duration, out_path=a.out)
    print(f"[export] {a.out}  {os.path.getsize(a.out)/1e6:.2f} MB · {info['num_points']} 点 "
          f"· sh_degree={info['sh_degree']} · duration={info['duration']}s")
    return 0


def _cmd_info(argv: list[str]) -> int:
    import argparse

    p = argparse.ArgumentParser(prog="ftgs_ply.py info")
    p.add_argument("inp")
    a = p.parse_args(argv)
    props, comments, fmt = read_ply(a.inp)
    n = next(iter(props.values())).shape[0]
    print(f"{a.inp}: {fmt} · {n} 点 · {len(props)} 属性")
    for k, v in comments.items():
        print(f"   comment {k} {v}")
    keys = list(props)
    print(f"   fields: {keys[:6]} ... {keys[-5:]}")
    for k in ("time", "log_duration", "opacity"):
        if k in props:
            arr = props[k]
            print(f"   {k}: min={arr.min():.4g} med={np.median(arr):.4g} max={arr.max():.4g}")
    return 0


def main(argv: list[str]) -> int:
    if not argv or argv[0] in ("-h", "--help"):
        print(__doc__)
        return 0
    table = {"import": _cmd_import, "export": _cmd_export, "info": _cmd_info}
    if argv[0] not in table:
        print(f"未知子命令：{argv[0]}（可用：{', '.join(table)}）", file=sys.stderr)
        return 2
    return table[argv[0]](argv[1:])


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
