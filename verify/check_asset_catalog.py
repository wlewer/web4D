"""资产目录一致性护栏：把"多处真源"的漂移变成可执行的失败。

检查面：
  1. 4DV 12 个案例：有 ONNX 就必须有 sidecar(N>0)，官方海报/封面文件存在；
  2. Visionary assets.json：每个条目的 .onnx 与海报存在；
  3. 引擎 ASSETS 与 Player GS_MODELS：Player 引用的 key 必须在引擎注册表里（防 timtalk 类静默回退）；
  4. sidecar 与 ONNX 输出维度一致（--deep，加载 ONNX，较慢）。

用法：
  .venv/Scripts/python.exe verify/check_asset_catalog.py [--deep]
"""
import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DV = ROOT / "runtime/4dv"
MANIFEST = DV / "api" / "v1" / "viewer-4dv.json"
MODELS = ROOT / "models"
MASTERS = MODELS / "4DGS" / "masters"
SEQ = MODELS / "4DGS" / "sequences"
VIS_DIR = MODELS / "4DGS" / "visionary"
BOOT = ROOT / "engine" / "src" / "web4d-boot.ts"
PLAYER = ROOT / "frontend" / "src" / "pages" / "Player.tsx"


def slug(case: str) -> str:
    return re.sub(r"[^a-z0-9]", "", case.lower())


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--deep", action="store_true", help="加载 ONNX 校验输出维度（慢）")
    ap.add_argument("--api", default="", help="如 http://127.0.0.1:5180：额外校验统一目录接口")
    a = ap.parse_args()
    fails: list[str] = []
    rows: list[str] = []

    items = json.loads(MANIFEST.read_text(encoding="utf-8"))["data"]["items"]
    onnx_count = 0
    for it in items:
        case = it["config_name"]
        onnx = MASTERS / f"real4dgs-{slug(case)}-hq.onnx"
        side = onnx.with_suffix(".meta.json")
        if not onnx.exists():
            continue
        onnx_count += 1
        if not side.exists():
            fails.append(f"[4dv] {case}: ONNX 存在但 sidecar 缺失")
            continue
        meta = json.loads(side.read_text(encoding="utf-8"))
        n = meta.get("N")
        if not isinstance(n, int) or n <= 0:
            fails.append(f"[4dv] {case}: sidecar.N 非法 {n!r}")
        poster = str(it.get("posterPath") or "")
        if poster.startswith("/4dgs/"):
            p = DV / poster.lstrip("/")
            if not p.exists():
                fails.append(f"[4dv] {case}: 海报缺失 {poster}")
        audio = str(it.get("audioPath") or "")
        if audio.startswith("/4dgs/") and not (DV / audio.lstrip("/")).exists():
            fails.append(f"[4dv] {case}: 原声缺失 {audio}")
        # 多段案例（rocket 静态相机轨迹除外）必须是「单段窗口 + motion.bin」资产：
        #   时长=timeOption 第一段窗口；否则 5s 的数据会被拉成整片时长，
        #   尾部点消失、长 σT 点被 motion×(t-μT) 甩成拖影（cat 掉头事故）。
        segs = [x for x in str(it.get("highPlyPath") or "").split(",") if x.strip()]
        to_vals = [v for v in str(it.get("timeOption") or "").split(",") if v.strip()]
        try:
            win = float(to_vals[1]) if len(to_vals) >= 2 else 0.0
        except ValueError:
            win = 0.0
        motion = onnx.with_suffix(".motion.bin")
        if len(segs) > 1 and case != "rocket" and win > 0:
            if not motion.exists():
                fails.append(f"[4dv] {case}: 多段资产缺 motion.bin（会逐帧 ONNX 推理且时间轴外推）")
            else:
                if motion.stat().st_size != n * 12:
                    fails.append(f"[4dv] {case}: motion.bin 字节 {motion.stat().st_size} != N×12={n * 12}")
                if abs(float(meta.get("duration") or 0) - win) > 1e-3:
                    fails.append(
                        f"[4dv] {case}: sidecar.duration={meta.get('duration')} != 本段窗口 {win}s")
        # 分段流式清单：存在则每段文件必须在、总时长必须等于 timeOption 之和
        seq_file = SEQ / f"{slug(case)}.json"
        seq_note = ""
        if seq_file.exists():
            try:
                mf = json.loads(seq_file.read_text(encoding="utf-8"))
                if mf.get("v") != 1:
                    fails.append(f"[seq] {case}: 清单缺 v=1（引擎按 v1 解析，新字段需升版本）")
                sg = mf.get("segments") or []
                to_cnt = len([v for v in str(it.get("timeOption") or "").split(",") if v.strip()]) // 2
                if to_cnt and len(sg) != to_cnt:
                    fails.append(f"[seq] {case}: 清单段数 {len(sg)} != timeOption 段数 {to_cnt}")
                total = sum(float(x.get("dur") or 0) for x in sg)
                if abs(float(mf.get("duration") or 0) - total) > 1e-3:
                    fails.append(f"[seq] {case}: 清单 duration={mf.get('duration')} != Σdur={total:.2f}")
                for x in sg:
                    for key in ("asset", "motion"):
                        rel = str(x.get(key) or "")
                        p2 = SEQ / rel.lstrip("/").replace("engine/models/4DGS/sequences/", "").replace("engine/models/sequences/", "")
                        if not rel or not p2.exists():
                            fails.append(f"[seq] {case}: 段文件缺失 {key}={rel}")
                seq_note = f" seq={len(sg)}段/{float(mf.get('duration') or 0):.1f}s"
            except Exception as e:
                fails.append(f"[seq] {case}: 清单解析失败 {e}")
        rows.append(f"  {case:<12} N={n:<9} sh={(meta.get('sh') or {}).get('deg', 'DC')} "
                    f"dur={meta.get('duration')} segs={len(segs)} motion={'Y' if motion.exists() else '-'}{seq_note}")

    vis_manifest = VIS_DIR / "assets.json"
    vis_count = 0
    if vis_manifest.exists():
        for it in json.loads(vis_manifest.read_text(encoding="utf-8")).get("items", []):
            s = it["slug"]
            vis_count += 1
            for f, what in ((VIS_DIR / f"{s}.onnx", "onnx"), (VIS_DIR / f"{s}.png", "poster")):
                if not f.exists():
                    fails.append(f"[visionary] {s}: {what} 缺失 {f.name}")
            rows.append(f"  vis:{s:<22} kind={it.get('kind', '4dgs')}")

    boot_keys = set(re.findall(r"^  ([A-Za-z0-9_]+): \{", BOOT.read_text(encoding="utf-8"), re.M))
    # 只取 GS_MODELS 数组内的 key；RENDER_SOURCES 里的 dv-*/gracia-*/matrix 不是引擎资产
    psrc = PLAYER.read_text(encoding="utf-8")
    m = re.search(r"const GS_MODELS = \[(.*?)\];", psrc, re.S)
    player_keys = set(re.findall(r'key: "([^"]+)"', m.group(1))) if m else set()
    for k in sorted(player_keys - boot_keys):
        fails.append(f"[player] GS_MODELS key '{k}' 不在引擎 ASSETS 里（会静默回退 proc）")

    # Player 自己的时长表必须与引擎 ASSETS.duration 一致，否则 UI 会显示 50s、
    # 实际只播 5s（分段窗口资产），时间轴撒谎。
    dm = re.search(r"const GS_MODEL_DURATION: Record<string, number> = \{(.*?)\};", psrc, re.S)
    if dm:
        for key, val in re.findall(r"(\w+):\s*([\d.]+)", dm.group(1)):
            blk = re.search(rf"^  {key}: \{{(.*?)^  \}},", BOOT.read_text(encoding="utf-8"), re.S | re.M)
            if not blk:
                continue
            mm = re.search(r"duration: ([\d.]+)", blk.group(1))
            if mm and abs(float(mm.group(1)) - float(val)) > 1e-6:
                fails.append(f"[player] {key}: Player 时长 {val}s != 引擎 ASSETS {mm.group(1)}s")

    if a.deep:
        import numpy as np
        import onnx
        from onnx import numpy_helper
        for onnx_path in sorted(MODELS.glob("real4dgs-*-hq.onnx")):
            m = onnx.load(str(onnx_path), load_external_data=False)
            dims = {o.name: [d.dim_value or d.dim_param for d in o.type.tensor_type.shape.dim] for o in m.graph.output}
            n_out = dims.get("gaussian_f16", [None])[0]
            side = onnx_path.with_suffix(".meta.json")
            meta = json.loads(side.read_text(encoding="utf-8")) if side.exists() else {}
            if meta.get("N") != n_out:
                fails.append(f"[deep] {onnx_path.name}: sidecar.N={meta.get('N')} != ONNX {n_out}")

    gracia_n = 0
    gf = ROOT / "runtime/gracia" / "demos.json"
    if gf.exists():
        try:
            gracia_n = len(json.loads(gf.read_text(encoding="utf-8")))
        except Exception:
            gracia_n = 0

    if a.api:
        import urllib.request
        try:
            d = json.load(urllib.request.urlopen(a.api.rstrip("/") + "/api/v1/asset-catalog?all=1", timeout=20))
            cnt = d.get("counts", {})
            rows.append(f"  catalog: total={cnt.get('total')} engine={cnt.get('engine')} three={cnt.get('three')} "
                        f"4dgs={cnt.get('4dgs')} avatar={cnt.get('avatar')} mesh={cnt.get('mesh')}")
            mint_n = 0
            mf = ROOT / "runtime/gracia" / "mint-assets.json"
            if mf.exists():
                mint_n = len(json.loads(mf.read_text(encoding="utf-8")))
            sub_n = 0
            sub_idx = ROOT / "runtime/submissions/index.json"
            if sub_idx.exists():
                try:
                    sub_n = sum(1 for x in json.loads(sub_idx.read_text(encoding="utf-8")).get("items", [])
                                if x.get("published") and (ROOT / "models" / str(x.get("asset_rel") or "")).is_file())
                except Exception:
                    sub_n = 0
            full_n = 0
            for fm in sorted(SEQ.glob("*/full/manifest.json")):
                if (fm.parent / "00.onnx").exists() and (fm.parent / "00.motion.bin").exists():
                    full_n += 1
            expect = onnx_count + vis_count + gracia_n + mint_n + sub_n + full_n + 15
            if cnt.get("total") != expect:
                fails.append(f"[catalog] total={cnt.get('total')} != 本地发现 {expect}")
            if cnt.get("iframe") != gracia_n + mint_n:
                fails.append(f"[catalog] iframe={cnt.get('iframe')} != Gracia 流 {gracia_n}+商店 {mint_n}")
            for it in d.get("items", []):
                if it.get("available") and it.get("renderer") == "engine" and not it.get("url"):
                    fails.append(f"[catalog] {it.get('id')}: available 但 url 为空")
                if it.get("sequence") and "seq=" not in str(it.get("url") or ""):
                    fails.append(f"[catalog] {it.get('id')}: 有分段清单但 url 未带 seq=")
                if it.get("renderer") == "iframe":
                    if not str(it.get("url") or "").startswith("/gracia/"):
                        fails.append(f"[catalog] {it.get('id')}: iframe 项 url 不在 /gracia/")
                    if it.get("poster") and not (ROOT / "runtime/gracia" / str(it["poster"]).replace("/gracia/", "")).exists():
                        fails.append(f"[catalog] {it.get('id')}: 海报文件缺失 {it.get('poster')}")
        except Exception as e:
            fails.append(f"[catalog] 接口不可用：{e}")

    print(f"4DV 可渲 {onnx_count}/12 · Visionary {vis_count} · 引擎 keys {len(boot_keys)} · Player keys {len(player_keys)}")
    print("\n".join(rows))
    if fails:
        print(f"\nFAIL {len(fails)} 项：")
        for f in fails:
            print("  -", f)
        return 1
    print("\nPASS 资产目录一致（未发现漂移）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
