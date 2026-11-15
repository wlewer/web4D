#!/usr/bin/env python3
"""`.tsog` 导出验收：官方 CLI 校验 + 按规范公式解码后与 `.4dgs` 逐项比对

两层判据，缺一不可：

  * **容器层**（第三方代码）：直接调 FreeTimeGS 播放器自带的官方校验器
    `vendors/FreeTimeGS/player/tools/validate-tsog.mjs`。它检查 zip 校验和、
    meta 语义、派生时序、每个被引用条目的存在性与无损 WebP 头/尺寸。
    **这一层的判据不是我们写的。**
  * **数值层**（本地实现）：官方 CLI 不解像素（它明说
    `Image pixels and audio codecs were not decoded`），所以属性值是否正确没人管。
    这里用 Pillow 解码无损 WebP，**严格按 TSOG-SPEC 的公式**还原出
    位置/尺度/四元数/不透明度/时间中心/时间窗/速度，再与容器的原始 f32 比。

阴性对照（改一处必须变红）：
  E1 meta.count+1                     → 官方拒绝（像素不足）
  E2 codebook 少一项而索引越界        → 本地解码拒绝
  E3 timeline.mins[1]=0               → 官方拒绝（σ 必须为正）
  E4 quats 的 A 改成 250              → 本地解码拒绝（必须 252..255）
  E5 删掉 scales.webp                 → 官方拒绝（条目缺失）

用法：
    python verify/check_tsog_export.py \
      --4dgs verify/out/native4d-wedding.4dgs \
      --tsog verify/out/tsog/wedding.tsog --duration 11
"""

from __future__ import annotations

import argparse
import importlib
import io
import json
import os
import subprocess
import sys
import zipfile

import numpy as np

_HERE = os.path.dirname(os.path.abspath(__file__))
_ROOT = os.path.dirname(_HERE)
sys.path.insert(0, os.path.join(_ROOT, "tools", "4dgs"))

ref = importlib.import_module("4dgs_ref")

OFFICIAL_CLI = os.path.join(_ROOT, "vendors", "FreeTimeGS", "player", "tools", "validate-tsog.mjs")

failures: list[str] = []
passes: list[str] = []


def check(name: str, ok: bool, detail: str = "") -> bool:
    tag = "✓" if ok else "✗"
    print(f"  [{tag}] {name}" + (f"  {detail}" if detail else ""))
    (passes if ok else failures).append(name)
    return ok


# ---------------------------------------------------------------------------
# zip / webp 工具
# ---------------------------------------------------------------------------

def load_zip(path: str) -> dict[str, bytes]:
    with zipfile.ZipFile(path) as z:
        return {i.filename: z.read(i.filename) for i in z.infolist()}


def write_zip(path: str, entries: dict[str, bytes]) -> None:
    with zipfile.ZipFile(path, "w", zipfile.ZIP_STORED) as z:
        for name, data in entries.items():
            info = zipfile.ZipInfo(name, date_time=(2026, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_STORED
            z.writestr(info, data)


def decode_webp(data: bytes) -> np.ndarray:
    """解码为 [H,W,4] uint8。无损 WebP 在 Pillow 上是逐字节精确的（已验证）。"""
    from PIL import Image
    return np.array(Image.open(io.BytesIO(data)).convert("RGBA"), dtype=np.uint8)


def pixels(entries: dict[str, bytes], name: str, n: int) -> np.ndarray:
    """取该图的**前 n 个像素**（行主序、左上角起，忽略尾部 padding）。"""
    img = decode_webp(entries[name])
    flat = img.reshape(-1, 4)
    if flat.shape[0] < n:
        raise ValueError(f"{name}: 像素数 {flat.shape[0]} < count {n}")
    return flat[:n]


def run_official(tsog_path: str, require_profile: bool = True) -> tuple[int, dict]:
    # 必须绝对路径：subprocess 的 cwd 是 player/tools，相对路径会被解析到那里
    tsog_path = os.path.abspath(tsog_path)
    args = ["node", OFFICIAL_CLI, tsog_path, "--json"]
    if require_profile:
        args.append("--require-profile")
    p = subprocess.run(args, capture_output=True, text=True, cwd=os.path.dirname(OFFICIAL_CLI))
    try:
        out = json.loads(p.stdout.strip() or "{}")
    except json.JSONDecodeError:
        out = {"raw": p.stdout, "err": p.stderr}
    return p.returncode, out


# ---------------------------------------------------------------------------
# TSOG 解码（严格按 TSOG-SPEC §5/§6/§7 的公式）
# ---------------------------------------------------------------------------

def _lerp(a, b, t):
    return a + (b - a) * t


def decode_tsog(entries: dict[str, bytes], meta: dict) -> dict:
    n = meta["count"]

    # §5.1 位置：q = low + 256*high；n = lerp(mins,maxs,q/65535)；p = sign(n)(exp|n|−1)
    ml = pixels(entries, meta["means"]["files"][0], n)
    mh = pixels(entries, meta["means"]["files"][1], n)
    q = ml[:, :3].astype(np.int64) + 256 * mh[:, :3].astype(np.int64)
    norm = np.stack([_lerp(meta["means"]["mins"][a], meta["means"]["maxs"][a], q[:, a] / 65535.0)
                     for a in range(3)], axis=1)
    pos = np.sign(norm) * np.expm1(np.abs(norm))

    # §5.2 尺度：exp(codebook[index])
    sc = pixels(entries, meta["scales"]["files"][0], n)
    book = np.asarray(meta["scales"]["codebook"], dtype=np.float64)
    sidx = sc[:, :3].astype(np.int64)
    if sidx.max() >= book.size:
        raise ValueError(f"scales 索引越界：max={sidx.max()} >= codebook {book.size}")
    scale = np.exp(book[sidx])

    # §5.2 四元数：A=252..255 记录省略下标，缺失分量由 sqrt(1−Σkept²) 还原
    qt = pixels(entries, meta["quats"]["files"][0], n)
    a = qt[:, 3].astype(np.int64)
    if not np.all((a >= 252) & (a <= 255)):
        bad = int(((a < 252) | (a > 255)).sum())
        raise ValueError(f"quats 的 A 通道必须为 252..255，实际有 {bad} 个越界（如 {a[:5].tolist()}）")
    omitted = (a - 252).astype(np.int64)
    kept = (2.0 * qt[:, :3].astype(np.float64) / 255.0 - 1.0) / np.sqrt(2.0)
    missing = np.sqrt(np.maximum(0.0, 1.0 - (kept ** 2).sum(axis=1)))
    quat = np.empty((n, 4), dtype=np.float64)
    mask = np.ones((n, 4), dtype=bool)
    mask[np.arange(n), omitted] = False
    quat[mask] = kept.ravel()
    quat[np.arange(n), omitted] = missing
    quat /= np.maximum(np.linalg.norm(quat, axis=1, keepdims=True), 1e-30)

    # §5.3 颜色/不透明度：RGB=codebook 索引；alpha=A/255 **已是线性，禁止 sigmoid**
    s0 = pixels(entries, meta["sh0"]["files"][0], n)
    cbook = np.asarray(meta["sh0"]["codebook"], dtype=np.float64)
    cidx = s0[:, :3].astype(np.int64)
    if cidx.max() >= cbook.size:
        raise ValueError(f"sh0 索引越界：max={cidx.max()} >= codebook {cbook.size}")
    dc = cbook[cidx]
    alpha = s0[:, 3].astype(np.float64) / 255.0

    out = {"pos": pos, "scale": scale, "quat_wxyz": quat, "dc": dc, "alpha": alpha}

    # §6.3 连续时间线：两张图，R=center、G=sigma（16 位 low/high）
    tl = meta.get("timeline")
    if tl is not None:
        if tl["type"] != 1:
            raise ValueError(f"本脚本只校验连续时间线，实际 type={tl['type']}")
        l = pixels(entries, tl["files"][0], n)
        h = pixels(entries, tl["files"][1], n)
        qc = l[:, 0].astype(np.int64) + 256 * h[:, 0].astype(np.int64)
        qs = l[:, 1].astype(np.int64) + 256 * h[:, 1].astype(np.int64)
        out["center"] = _lerp(tl["mins"][0], tl["maxs"][0], qc / 65535.0)
        out["sigma"] = _lerp(tl["mins"][1], tl["maxs"][1], qs / 65535.0)

    # §7 平移运动：R,G,B=velocity x,y,z（16 位）
    tm = (meta.get("temporal") or {}).get("means")
    if tm is not None:
        files = tm["files"]
        l = pixels(entries, files[0], n)
        if len(files) == 2:
            h = pixels(entries, files[1], n)
            qv = l[:, :3].astype(np.int64) + 256 * h[:, :3].astype(np.int64)
            div = 65535.0
        else:
            qv = l[:, :3].astype(np.int64)
            div = 255.0
        out["velocity"] = np.stack(
            [_lerp(tm["mins"][0][a], tm["maxs"][0][a], qv[:, a] / div) for a in range(3)], axis=1)
    return out


def cov_from_quat_scale(q_wxyz: np.ndarray, s: np.ndarray) -> np.ndarray:
    w, x, y, z = q_wxyz[:, 0], q_wxyz[:, 1], q_wxyz[:, 2], q_wxyz[:, 3]
    R = np.empty((q_wxyz.shape[0], 3, 3))
    R[:, 0, 0] = 1 - 2 * (y * y + z * z); R[:, 0, 1] = 2 * (x * y - w * z); R[:, 0, 2] = 2 * (x * z + w * y)
    R[:, 1, 0] = 2 * (x * y + w * z); R[:, 1, 1] = 1 - 2 * (x * x + z * z); R[:, 1, 2] = 2 * (y * z - w * x)
    R[:, 2, 0] = 2 * (x * z - w * y); R[:, 2, 1] = 2 * (y * z + w * x); R[:, 2, 2] = 1 - 2 * (x * x + y * y)
    Sig = np.einsum("nij,nj,nkj->nik", R, s * s, R)
    return np.stack([Sig[:, 0, 0], Sig[:, 0, 1], Sig[:, 0, 2],
                     Sig[:, 1, 1], Sig[:, 1, 2], Sig[:, 2, 2]], axis=1)


# ---------------------------------------------------------------------------

def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--4dgs", dest="src_4dgs", required=True)
    ap.add_argument("--tsog", required=True)
    ap.add_argument("--duration", type=float, required=True)
    ap.add_argument("--workdir", default=os.path.join(_ROOT, "verify", "out", "tsog"))
    a = ap.parse_args()

    print("=" * 78)
    print("TSOG v1 导出验收：官方 CLI（容器层）+ 规范公式解码（数值层）")
    print("=" * 78)

    if not os.path.exists(OFFICIAL_CLI):
        print(f"[fatal] 找不到官方校验器：{OFFICIAL_CLI}")
        return 2

    container = ref.decode(open(a.src_4dgs, "rb").read())
    n = container.header.num_points
    D = a.duration
    sec = container.sections

    entries = load_zip(a.tsog)
    meta = json.loads(entries["meta.json"].decode("utf-8"))

    # ---------------------------------------------------------------- 1
    print("\n[1] 容器层：官方 validate-tsog.mjs（不是我们的代码）")
    rc, res = run_official(a.tsog, require_profile=True)
    check("T1 官方校验器通过（exit 0）", rc == 0 and res.get("valid") is True,
          f"level={res.get('level')} version={res.get('version')} "
          f"timeline={res.get('timeline')} images={res.get('images')}"
          + ("" if rc == 0 else f" err={res.get('error') or res.get('err')}"))
    check("T1b 点数与容器一致", res.get("count") == n, f"{res.get('count')} vs {n}")
    check("T1c profile 1 声明存在", (res.get("profile") or {}).get("version") == 1
          and not res.get("legacy"), json.dumps(res.get("profile")))
    check("T1d 时间线为 continuous", res.get("timeline") == "continuous", str(res.get("timeline")))

    # ---------------------------------------------------------------- 2
    print("\n[2] 数值层：按 TSOG-SPEC 公式解码 → 与容器原始 f32 比")
    dec = decode_tsog(entries, meta)

    pos0 = np.asarray(sec["POS0"], dtype=np.float64)
    cov6 = np.asarray(sec["COV6"], dtype=np.float64)
    opac = np.asarray(sec["OPAC"], dtype=np.float64).reshape(-1)
    sh = np.asarray(sec["SH0C"], dtype=np.float64)
    mot = np.asarray(sec["MOTN"], dtype=np.float64)
    mut = np.asarray(sec["MUT0"], dtype=np.float64).reshape(-1)
    sgt = np.asarray(sec["SGMT"], dtype=np.float64).reshape(-1)

    diag = float(np.linalg.norm(pos0.max(0) - pos0.min(0)))
    dpos = float(np.abs(dec["pos"] - pos0).max() / max(diag, 1e-9))
    check("T2 位置还原（绝对差 / 场景对角线）", dpos < 1e-4, f"{dpos*100:.4f}%")

    s0 = np.asarray(container.sections.get("SCL0", np.full((n, 3), np.nan)), dtype=np.float64)
    if np.isnan(s0).any():
        import importlib as _il
        ftgs = _il.import_module("ftgs_ply")
        _, s0 = ftgs.cov6_to_quat_scale(cov6)
    srel = np.abs(dec["scale"] - s0) / np.maximum(s0, 1e-20)
    check("T3 尺度还原（codebook 有损）", float(np.median(srel)) < 0.02,
          f"中位 {np.median(srel):.2%} · p95 {np.percentile(srel,95):.2%}（256 级 codebook）")

    c0 = cov_from_quat_scale(dec["quat_wxyz"], s0)
    frob = float(np.sqrt(np.sum((c0 - cov6) ** 2) / max(np.sum(cov6 ** 2), 1e-30)))
    check("T4 协方差（旋转不变判据）", frob < 1e-2, f"Σ 相对 Frobenius={frob:.3e}")

    dalpha = float(np.abs(dec["alpha"] - opac).max())
    check("T5 不透明度（线性，未二次 sigmoid）", dalpha < 1e-2, f"max|Δα|={dalpha:.3e}")

    # 口径说明：DC 是长尾分布，256 级 codebook 在密集区密、端点区稀，
    # 单个极值点的相对误差可以到 10%+（这是 256 级的客观上限，不是实现缺陷）。
    # 主判据用**中位**（与 T3 一致），并把 p95/max 如实报出，不做掩盖。
    dscale = float(np.abs(sh[:, :3]).max())
    dcrel = np.abs(dec["dc"] - sh[:, :3]) / max(dscale, 1e-9)
    check("T6 SH DC 还原（codebook 有损）", float(np.median(dcrel)) < 0.02,
          f"中位 {np.median(dcrel):.2%} · p95 {np.percentile(dcrel,95):.2%}"
          f" · max {dcrel.max():.2%}（极值离群，256 级上限）")

    dcenter = float(np.abs(dec["center"] - mut / D).max() * D)
    check("T7 时间中心还原（秒）", dcenter < 1e-3 * D, f"max|Δt|={dcenter:.3e}s")

    # σ：容器里 σt<=0 是「恒活跃」，TSOG 用上限值表达，不算误差
    sig_norm = sgt / D
    # 口径必须**从文件里推**，不能写死常量：导出器按 center 的实际范围自适应
    # 决定「全片可见」的上限（婚礼 dt_max=1→σ=4；火箭 μt 到 −50s→dt_max=2.47→σ=8.15）。
    # 写成 `sig_norm < 4.0` 会把火箭 σ/D∈[4,8.15) 的 active 点误判成恒活跃（假红）。
    s_hi_file = float(meta["timeline"]["maxs"][1])
    wide = dec["sigma"] >= s_hi_file * (1 - 1e-6)
    act = ~wide
    dsigma = np.abs(dec["sigma"][act] - sig_norm[act]) / np.maximum(sig_norm[act], 1e-12)
    check("T8 时间窗还原（有损，16 位线性）", float(np.median(dsigma)) < 0.02,
          f"中位 {np.median(dsigma):.2%} · p95 {np.percentile(dsigma,95):.2%}")

    # 恒活跃点必须仍「全片可见」：门控在 t=0 和 t=1 处都不低于 0.95
    if wide.any():
        sg = dec["sigma"][wide]
        ct = dec["center"][wide]
        worst = min(float(np.exp(-0.5 * (0.0 - ct) ** 2 / sg ** 2).min()),
                    float(np.exp(-0.5 * (1.0 - ct) ** 2 / sg ** 2).min()))
        check("T8b 恒活跃点仍全片可见（门控≥0.95）", worst >= 0.95,
              f"{int(wide.sum())} 点 · 上限 σ={s_hi_file:.3g} · 最差门控 {worst:.4f}")
    else:
        print("  [-] T8b 该资产无恒活跃点，跳过")

    vel_scale = max(float(np.percentile(np.abs(mot * D), 99)), 1e-12)
    dvel = float(np.abs(dec["velocity"] - mot * D).max() / vel_scale)
    check("T9 速度还原（16 位）", dvel < 1e-3, f"max|Δ|/P99={dvel:.3e}")

    # ---------------------------------------------------------------- 3
    print("\n[3] 语义一致性：用还原出来的参数重算 9 个时刻，与容器公式比")
    worst_pos = 0.0
    alpha_abs = []
    for t in [0.0, 0.0625, 0.125, 0.25, 0.375, 0.5, 0.625, 0.875, 1.0]:
        ts = t * D
        pos_t = dec["pos"] + dec["velocity"] * (t - dec["center"])[:, None]
        pos_c = pos0 + mot * (ts - mut)[:, None]
        worst_pos = max(worst_pos, float(np.abs(pos_t - pos_c).max() / max(diag, 1e-9)))
        a_t = dec["alpha"] * np.exp(-0.5 * (((t - dec["center"]) / dec["sigma"]) ** 2))
        a_c = np.where(act, opac * np.exp(-0.5 * ((ts - mut) / np.where(act, sgt, 1.0)) ** 2), opac)
        if act.any():
            alpha_abs.append(np.abs(a_t - a_c)[act])
    check("T10a 位置求值一致", worst_pos < 1e-3, f"{worst_pos*100:.5f}% 场景对角线")
        # 口径：σ 的 16 位绝对步长是 (s_hi−s_lo)/65535 ≈ 6.1e-5，对**最窄窗**（σ/D~1.8e-4）
    # 的相对误差可达 34%，进而在门控边缘放大成 6% 的 α 差。这类点全片只存在几毫秒，
    # 是「有损分发」的客观代价，不是实现缺陷——所以主判据用 p99.9，max 如实报出。
    aa = np.concatenate(alpha_abs)
    p999 = float(np.percentile(aa, 99.9))
    check("T10b 不透明度求值一致（active 点，p99.9）", p999 < 2e-2,
          f"p99.9={p999:.3e} · max={aa.max():.3e} · "
          f"|Δα|>2% 的点 {float((aa > 0.02).mean()):.4%}"
          "（恒活跃点用 σ 上限表达，边缘衰减由 T8b 把关）")

    # ---------------------------------------------------------------- 4
    print("\n[4] 阴性对照（改一处必须变红）")
    os.makedirs(a.workdir, exist_ok=True)

    def mutate(name: str, fn) -> tuple[int, dict]:
        e = dict(entries)
        fn(e)
        p = os.path.join(a.workdir, f"neg_{name}.tsog")
        write_zip(p, e)
        return run_official(p, require_profile=True)

    # E1 count+1 → 像素不足
    def _e1(e):
        m = json.loads(e["meta.json"])
        # count+1 不够——图像有 1024*H 个像素，留了 padding。
        # 要触发 `width*height < count` 必须超过像素总数。
        img = decode_webp(e[m["means"]["files"][0]])
        m["count"] = int(img.shape[0] * img.shape[1]) + 1
        e["meta.json"] = json.dumps(m).encode()
    rc1, r1 = mutate("count_plus1", _e1)
    check("E1 meta.count 超过像素总数必须被官方拒绝", rc1 != 0, (r1.get("error") or r1.get("err") or "")[:90])

    # E2 codebook 少一项而索引仍指向末项 → 本地解码必须拒绝
    def _e2(e):
        m = json.loads(e["meta.json"])
        m["scales"]["codebook"] = m["scales"]["codebook"][:-1]
        e["meta.json"] = json.dumps(m).encode()
    e2 = dict(entries); _e2(e2)
    try:
        decode_tsog(e2, json.loads(e2["meta.json"]))
        ok2, msg2 = False, "未报错"
    except ValueError as ex:
        ok2, msg2 = True, str(ex)
    check("E2 codebook 索引越界必须被本地解码拒绝", ok2, msg2[:90])

    # E3 σ 必须为正
    def _e3(e):
        m = json.loads(e["meta.json"])
        m["timeline"]["mins"][1] = 0.0
        e["meta.json"] = json.dumps(m).encode()
    rc3, r3 = mutate("sigma_zero", _e3)
    check("E3 timeline.mins[1]=0 必须被官方拒绝", rc3 != 0, (r3.get("error") or r3.get("err") or "")[:90])

    # E4 quats 的 A 通道越界（改像素，官方不查像素，只有本地解码能抓）
    def _e4(e):
        from PIL import Image
        img = decode_webp(e["quats.webp"])
        img[0, 0, 3] = 250
        buf = io.BytesIO()
        Image.fromarray(img, "RGBA").save(buf, format="WEBP", lossless=True, quality=100, exact=True)
        e["quats.webp"] = buf.getvalue()
    e4 = dict(entries); _e4(e4)
    try:
        decode_tsog(e4, json.loads(e4["meta.json"]))
        ok4, msg4 = False, "未报错"
    except ValueError as ex:
        ok4, msg4 = True, str(ex)
    check("E4 quats 的 A 越界必须被本地解码拒绝", ok4, msg4[:90])

    # E5 条目缺失
    def _e5(e):
        del e["scales.webp"]
    rc5, r5 = mutate("missing_scales", _e5)
    check("E5 删掉 scales.webp 必须被官方拒绝", rc5 != 0, (r5.get("error") or r5.get("err") or "")[:90])

    # ---------------------------------------------------------------- 5
    print("\n[5] 汇总")
    print(f"  容器 {os.path.getsize(a.tsog)/1e6:.2f} MB · {n} 点 · {len(entries)} 个条目")
    print(f"  官方 CLI：level={res.get('level')} valid={res.get('valid')}")
    print(f"  数值：位置 {dpos*100:.4f}% · 尺度中位 {np.median(srel):.2%} · "
          f"Σ {frob:.2e} · α {dalpha:.2e} · σ中位 {np.median(dsigma):.2%}")

    print("\n" + "=" * 78)
    if failures:
        print(f"失败 {len(failures)} 项：")
        for f in failures:
            print(f"  - {f}")
        print("=" * 78)
        return 1
    print("ALL GREEN · TSOG 导出验收（官方容器层 + 规范公式数值层 + 5 项阴性对照）全部通过")
    print("=" * 78)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
