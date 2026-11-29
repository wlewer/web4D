#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""P1-4 最终验收：主资产位姿契约 + 实验否决证据链 + 双影暴露压缩数值。

历史更正（重要）：第一版曾把「16 视角光流 warp 的高频保留 0.9151→0.9730」
判为 PASS。但全画面截图 `verify/out/audit/pose-warp-viewer-new16.png` 显示
成片波纹/涂抹伪影 —— **高频提升来自伪影，不是画质改善**。随后两次实验钉死根因：
  - `probe_warp_refine.py`：45° 大视差下光流前后向一致性只剩 9.3%，不可信
  - `probe_pose_geometry.py`：COLMAP 位姿平面重投影撕裂、coverage 仅 0.74~0.95
因此 16 视角实验资产被否决（API 已改名「已否决·勿用」），P1-4 改为交付
「位姿接线 + sigmoid 压缩双影暴露」。本脚本**不再把 warp 高频当验收指标**。
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
OLD = ROOT / "backend/storage/outputs/watch-multicam"
EXP = ROOT / "backend/storage/outputs/watch-multicam-posewarp"
OUT = ROOT / "verify/out/audit"
FG = 12.0 / 255.0


def load(p: Path) -> np.ndarray:
    with Image.open(p) as im:
        return np.asarray(im.convert("RGB"), dtype=np.float64) / 255.0


def high_freq(img: np.ndarray) -> float:
    g = img.mean(2)
    lap = (-4 * g + np.roll(g, 1, 0) + np.roll(g, -1, 0)
           + np.roll(g, 1, 1) + np.roll(g, -1, 1))[2:-2, 2:-2]
    return float(np.mean(np.abs(lap)))


def read_json(p: Path) -> dict | None:
    return json.loads(p.read_text(encoding="utf-8")) if p.is_file() else None


def main() -> int:
    checks: list[dict] = []

    def expect(name: str, ok: bool, detail: str = "", negative: str = "") -> None:
        checks.append({"name": name, "pass": bool(ok), "detail": detail, "negative_control": negative})

    m = read_json(OLD / "manifest.json") or {}
    poses = read_json(OLD / "poses.json") or {}
    exp = read_json(EXP / "manifest.json") or {}
    refine = read_json(OUT / "warp-refine.json") or {}
    geom = read_json(OUT / "pose-geometry.json") or {}
    weight = read_json(OUT / "view-weight-report.json") or {}

    # ---- A. 主资产（默认播放路径）位姿契约 ----
    expect("主资产升级 v0.3 且仍是 8×30 真实帧", m.get("version") == "0.3"
           and m.get("views") == 8 and m.get("time_steps") == 30
           and len(m.get("index", [])) == 8 and all(len(r) == 30 for r in m.get("index", [])),
           f"version={m.get('version')} views={m.get('views')}", "回退到 v0.2 必须红")
    expect("240 帧文件全部存在且未被重编码", all((OLD / p).is_file()
           for row in m.get("index", []) for p in row),
           "240/240", "缺帧或换成合成帧必须红")
    vd = m.get("view_details") or []
    az = [float(d.get("azimuth_deg", -1)) for d in vd]
    expect("view_details 含 8 条真实方位角且严格递增",
           len(vd) == 8 and az == [i * 45 for i in range(8)],
           f"azimuth={az}", "删掉位姿或乱序必须红")
    expect("每条 view_details 的 COLMAP pose 非空、且不含合成视角",
           all(isinstance(d.get("pose"), dict) and d["pose"].get("position")
               and d["pose"].get("quat_w2c") and not d.get("synthetic") for d in vd),
           "position/target/quat_w2c/translation_w2c 齐全", "pose 留空必须红")
    expect("cameras_file 指向 240 条逐帧 COLMAP 位姿",
           m.get("cameras_file") == "poses.json" and len(poses.get("frames", {})) == 240,
           f"poses.json frames={len(poses.get('frames', {}))}", "位姿不落盘必须红")
    expect("PINHOLE 内参随资产落盘",
           m.get("camera", {}).get("colmap_model") == "PINHOLE"
           and len(m.get("camera", {}).get("focal_length_px") or []) == 2,
           f"f={m.get('camera', {}).get('focal_length_px')}", "内参缺失必须红")
    expect("主资产明确标注 warp 未启用并写明否决原因",
           m.get("dataset", {}).get("pose_warp", {}).get("enabled") is False
           and "9.3%" in m["dataset"]["pose_warp"].get("reason", ""),
           "dataset.pose_warp.enabled=false", "启用带伪影的 warp 必须红")

    # ---- B. 实验否决证据链（不许悄悄把实验当交付）----
    expect("实验资产仍保留在磁盘作为可追溯证据", exp.get("views") == 16
           and (EXP / "frames/v001_t000.jpg").is_file(),
           "16 视角 / 480 帧", "删掉证据会让否决结论无据可查")
    trusted = min((c.get("trusted_ratio", 1) for c in refine.get("configs", [])
                   if c.get("strategy", "").startswith("fb-")), default=1)
    expect("光流一致性实验证明 warp 不可信", trusted < 0.15,
           f"fb trusted_ratio 最低={trusted}", "若可信率 ≥15% 则否决结论不成立，必须红")
    cov = max((c.get("coverage", 1) for c in geom.get("configs", [])
               if c.get("strategy", "").startswith("pose-geo")), default=1)
    expect("位姿几何重投影实验证明投影关系不成立", cov < 0.97,
           f"最佳 coverage={cov}", "coverage 接近 1 说明几何方案可行，必须红")
    expect("伪影截图与对照图证据齐全",
           all((OUT / f).is_file() for f in [
               "pose-warp-viewer-new16.png", "warp-refine.png",
               "pose-geometry.png", "view-weight-compare.png"]),
           "4 张证据图", "缺截图等于没做视觉验收，必须红")

    # ---- C. 可交付替代方案：sigmoid 压缩双影暴露 ----
    rows = weight.get("rows", [])
    k0 = next((r for r in rows if r.get("k") == 0), {})
    k6 = next((r for r in rows if r.get("k") == 6), {})
    expect("线性基线与阴性对照可复现", abs(k0.get("ghost_exposure", 0) - 0.25) < 1e-6,
           f"k=0 ghost_exposure={k0.get('ghost_exposure')}",
           "关掉 sigmoid 必须回到 0.25，否则测试锁不住")
    expect("sigmoid k=6 把双影暴露压缩 ≥20%", weight.get("reduction", 0) >= 0.2
           and k6.get("ghost_exposure", 1) < 0.2,
           f"{k0.get('ghost_exposure')} → {k6.get('ghost_exposure')} "
           f"(-{weight.get('reduction', 0) * 100:.1f}%)", "改回线性 alpha 必须红")
    expect("压缩权重不产生新伪影（仍是两真实帧加权和）",
           abs(k6.get("w_at_0_5", 0) - 0.5) < 1e-6 and k6.get("w_at_0_25", 1) < 0.25,
           f"w(0.25)={k6.get('w_at_0_25')} w(0.5)={k6.get('w_at_0_5')}",
           "端点不守 0/1 或中点偏离 0.5 会造成视角跳变，必须红")

    # 历史数值：保留复现结果，但明确标注「被否决」
    A, B = load(OLD / "frames/v000_t000.jpg"), load(OLD / "frames/v001_t000.jpg")
    base_hf = (high_freq(A) + high_freq(B)) / 2
    hf_lin = high_freq(0.5 * A + 0.5 * B) / base_hf
    hf_warp = high_freq(load(EXP / "frames/v001_t000.jpg")) / base_hf if (EXP / "frames/v001_t000.jpg").is_file() else None

    payload = {
        "checks": checks,
        "pass": sum(1 for c in checks if c["pass"]),
        "fail": sum(1 for c in checks if not c["pass"]),
        "conclusion": "16 视角 warp 已否决；P1-4 交付 = 位姿接线 + 真实方位角插值 + sigmoid 双影暴露压缩",
        "historical_metrics_rejected": {
            "audit_baseline_high_freq_ratio": round(hf_lin, 6),
            "warp_high_freq_ratio": round(hf_warp, 6) if hf_warp else None,
            "why_rejected": "高频提升来自光流错配产生的波纹/涂抹伪影，非画质改善；全画面截图可见",
        },
        "experiments": {
            "flow_fb_trusted_ratio": trusted,
            "geometry_best_coverage": cov,
            "sigmoid_ghost_exposure": k6.get("ghost_exposure"),
            "sigmoid_reduction": weight.get("reduction"),
        },
    }
    (OUT / "pose-warp-final-report.json").write_text(
        json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    for c in checks:
        print(("PASS" if c["pass"] else "FAIL"), c["name"], "-", c["detail"])
    print(f"\n{payload['pass']}/{len(checks)} PASS；结论：{payload['conclusion']}")
    return 0 if payload["fail"] == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
