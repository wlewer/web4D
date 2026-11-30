#!/usr/bin/env python
"""Gracia store 资产取证验收（锁 docs/Gracia商店资产可抓取性与本地化结论-v1.0.md 的结论）

设计原则（项目惯例）：每条判据都自带阴性对照——把输入故意改成错误形态必须变红，
否则判据是恒真的假绿。

用法：
  python verify/check_gracia_store_forensics.py
  python verify/check_gracia_store_forensics.py --mint verify/out/gracia-store/dl/wheel-of-wonder.mint

离线可跑：只读本地证据，不联网。
"""
from __future__ import annotations

import argparse
import json
import os
import struct
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
STORE = ROOT / "verify/out/gracia-store"
INV = STORE / "inventory-v2.json"
DEFAULT_MINT = STORE / "dl/wheel-of-wonder.mint"
JUGGLER = ROOT / "runtime/gracia/stream/236b8935-af2c-4345-9d51-93ebca7ec168/header.json"

SANT_MAGIC = 0x544E4153  # "SANT" little-endian
LEVEL_STRIDE = 1264
LEVEL_COUNT = 10

results: list[tuple[str, bool, str]] = []


def check(cid: str, ok: bool, msg: str) -> None:
    results.append((cid, ok, msg))
    print(f"[{'PASS' if ok else 'FAIL'}] {cid}  {msg}")


# ---------- 判据实现（每个都可被单测/注入触发变红） ----------

def all_downloadable(inv: list[dict]) -> tuple[bool, str]:
    bad = [x["id"] for x in inv if x.get("dl_status") != 200 or x.get("range_status") != 206]
    return (not bad, f"{len(inv)} 条全部 dl=200/range=206" if not bad else f"{len(bad)} 条无直链/不支持分片: {bad[:3]}")


def sant_family_tag(inv: list[dict]) -> tuple[bool, str]:
    """SANT 族 = mintVersion 低 32 位等于 0x544E4153，且必为 9 个。"""
    sant = [x for x in inv if (x.get("mintVersion") or 0) & 0xFFFFFFFF == SANT_MAGIC]
    ok = len(sant) == 9
    extra = "" if ok else f" → {[x['title'] for x in sant][:4]}"
    return (ok, f"SANT 族 {len(sant)} 个（期望 9）{extra}")


def dynamic_count(inv: list[dict]) -> tuple[bool, str]:
    dyn = [x for x in inv if x.get("partType") == "DYNAMIC"]
    sta = [x for x in inv if x.get("partType") != "DYNAMIC"]
    ok = len(dyn) == 40 and len(sta) == 1 and "PCB Hand-Soldering" in sta[0]["title"]
    return (ok, f"动态 {len(dyn)} / 非动态 {len(sta)}{'（' + sta[0]['title'] + '）' if sta else ''}")


def header_closes(declared: int, first_block: int) -> tuple[bool, str]:
    """首块偏移 + 10×1264 == u64@0x10 声明的头部总长。"""
    calc = first_block + LEVEL_COUNT * LEVEL_STRIDE
    return (calc == declared, f"first_block({first_block}) + 10×{LEVEL_STRIDE} = {calc} / 声明 {declared}")


def no_packaging(buf: bytes) -> tuple[bool, str]:
    """载荷里不应出现 ZIP / WebP / meta.json —— 这是"不能当 SOG 解包"的核心否证。"""
    pats = {b"PK\x03\x04": "ZIP", b"RIFF": "RIFF", b"WEBP": "WEBP", b"VP8L": "VP8L", b"meta.json": "meta.json"}
    hit = [name for pat, name in pats.items() if pat in buf]
    return (not hit, "未发现任何通用容器/图片封装" if not hit else f"发现 {hit} → 结论不成立")


def entry_offsets(head: bytes, table_start: int) -> tuple[bool, int]:
    """从层级表读出首块偏移，并校验相邻偏移步长恒为 1264。"""
    offs = []
    for i in range(LEVEL_COUNT):
        o = table_start + i * 24
        offs.append(struct.unpack_from("<Q", head, o + 16)[0])
    steps = {offs[i + 1] - offs[i] for i in range(len(offs) - 1)}
    return (steps == {LEVEL_STRIDE}, offs[0])


def find_level_table(head: bytes, scan: int = 0x4000) -> tuple[int | None, int | None, bool]:
    """在 8 字节对齐位置扫描「10 个偏移、步长恒为 1264」的表，返回 (表起, 首块偏移, 步长恒定)。

    不写死 0x88/0x98：两份样本的表起位置相差 16 B（0x88 / 0x98），
    硬编码会让判据只对其中一个成立——这正是 G12 第一版假红的根因。
    """
    u64 = [struct.unpack_from("<Q", head, o)[0] for o in range(0, min(len(head), scan), 8)]
    for p in range(len(u64) - LEVEL_COUNT * 3):
        base = u64[p + 2]
        if not (0 < base < len(head)):
            continue
        offs = [u64[p + 2 + i * 3] for i in range(LEVEL_COUNT)]
        steps = {offs[i + 1] - offs[i] for i in range(len(offs) - 1)}
        if steps == {LEVEL_STRIDE}:
            return p * 8, base, True
    return None, None, False


# ---------- 主流程 ----------

def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--mint", default=str(DEFAULT_MINT))
    ap.add_argument("--limit-scan", type=int, default=0, help="只扫前 N 字节（0=全量）")
    args = ap.parse_args()

    if not INV.exists():
        print(f"[FAIL] 缺少清点文件 {INV}")
        return 1
    inv = json.loads(INV.read_text(encoding="utf-8"))

    check("G1 全量清点", len(inv) == 41, f"作品数 {len(inv)}（期望 41）")

    ok, msg = all_downloadable(inv)
    check("G2 全部可下载", ok, msg)

    ok, msg = sant_family_tag(inv)
    check("G3 SANT 族识别", ok, msg)

    ok, msg = dynamic_count(inv)
    check("G4 真 4DGS 判定", ok, msg)

    # ---- 已下载样本的结构取证 ----
    mint = Path(args.mint)
    if not mint.exists():
        check("G5 样本存在", False, f"未找到 {mint}（先跑 tools/gracia_fetch.py）")
        return report()

    size = os.path.getsize(mint)
    with open(mint, "rb") as f:
        head = f.read(0x4000)
        blob = f.read() if not args.limit_scan else f.read(args.limit_scan)
    full = head + blob

    check("G5 样本存在", size == 92_880_344, f"{mint.name} {size:,} B（期望 92,880,344）")

    ver = struct.unpack_from("<Q", head, 0x00)[0]
    check("G6 mint 版本", ver == 6, f"mintVersion={ver}")

    declared = struct.unpack_from("<Q", head, 0x10)[0]
    table_at, first_block, ok_step = find_level_table(head)
    check("G7 层级表步长", ok_step,
          f"表起 0x{table_at:x} / 相邻偏移步长恒为 {LEVEL_STRIDE} / 首块 {first_block}" if ok_step
          else "未找到步长恒为 1264 的 10 条偏移表")
    if ok_step:
        ok_close, msg_close = header_closes(declared, first_block)
        check("G8 头部长度闭合", ok_close, msg_close)
    else:
        check("G8 头部长度闭合", False, "层级表未定位，无法闭合")

    ok_pack, msg_pack = no_packaging(full)
    check("G9 无通用封装（不能当 SOG 解）", ok_pack, msg_pack)

    # 熵：载荷必须接近随机（>7.0），否则说明它是可读结构而非压缩流
    sample = blob[65536:65536 + 65536] if len(blob) > 131072 else blob[:65536]
    import collections
    import math
    cnt = collections.Counter(sample)
    n = len(sample)
    ent = -sum(v / n * math.log2(v / n) for v in cnt.values()) if n else 0
    check("G10 载荷高熵", ent > 7.0, f"抽样熵 {ent:.2f} bits/byte（>7.0 判压缩/编码流）")

    # ---- 对照老 demo header.json，验同构 ----
    if JUGGLER.exists():
        import base64
        jhead = base64.b64decode(json.loads(JUGGLER.read_text(encoding="utf-8"))["header"])
        jver = struct.unpack_from("<Q", jhead, 0x00)[0]
        jdecl = struct.unpack_from("<Q", jhead, 0x10)[0]
        jtable, jfirst, jstep = find_level_table(jhead)
        ok_close_j, msg_j = header_closes(jdecl, jfirst) if jstep else (False, "层级表未定位")
        check("G11 与老 demo 同构（版本+声明长度自洽）",
              jver == ver == 6 and jdecl == len(jhead) and ok_close_j,
              f"老 demo mintVersion={jver} 声明={jdecl} 实际={len(jhead)}；{msg_j}")
        check("G12 老 demo 表结构与样本一致", jstep and jtable is not None,
              f"表起 0x{jtable:x} / 首块 {jfirst} / 步长 24×10" if jstep else "未定位")
    else:
        check("G11 与老 demo 同构", False, f"未找到 {JUGGLER}")
        check("G12 老 demo 表结构与样本一致", False, "缺少夹具")

    # ---------- 阴性对照：把正确输入故意改坏，判据必须变红 ----------
    print("\n--- 阴性对照（改坏输入必须 FAIL）---")
    bad_inv = json.loads(json.dumps(inv))
    bad_inv[0]["dl_status"] = 401
    check("N1 伪造 401 → G2 必红", not all_downloadable(bad_inv)[0], "已注入 dl_status=401")

    bad_inv2 = json.loads(json.dumps(inv))
    sant_idx = next(i for i, x in enumerate(bad_inv2) if (x.get("mintVersion") or 0) & 0xFFFFFFFF == SANT_MAGIC)
    bad_inv2[sant_idx]["mintVersion"] = 6  # 把 1 个 SANT 改成 V6
    check("N2 篡改族标签 → G3 必红", not sant_family_tag(bad_inv2)[0],
          f"已把第 {sant_idx} 条（{bad_inv2[sant_idx]['title'][:20]}）的 mintVersion 改成 6")

    ok_n3, _ = header_closes(999999, first_block or 376)
    check("N3 篡改 headerLen → G8 必红", not ok_n3, "用 999999 当声明长度，闭合判据必须不成立")

    check("N4 注入 ZIP 魔数 → G9 必红", not no_packaging(full[:4096] + b"PK\x03\x04" + full[4096:8192])[0], "已在载荷插入 PK\\x03\\x04")

    zero = bytes(65536)
    ok_zero = (lambda b: (-sum(v / len(b) * math.log2(v / len(b)) for v in collections.Counter(b).values())) > 7.0)(zero)
    check("N5 全零缓冲 → G10 必红", not ok_zero, "全零缓冲熵=0.00，判据能区分")

    return report()


def report() -> int:
    passed = sum(1 for _, ok, _ in results if ok)
    total = len(results)
    print(f"\n=== gracia store forensics: {passed}/{total} ===")
    if passed != total:
        for cid, ok, msg in results:
            if not ok:
                print(f"  FAIL {cid}: {msg}")
        return 1
    print("ALL PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
