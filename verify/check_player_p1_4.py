#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""P1-4 静态判据：位姿接线必须真的接上，而不是只写进 manifest。

每条都注明「改回旧写法必须变红」；运行时/数值判据另见
verify/check_pose_warp.py 与 verify/probe_pose_warp_viewer.cjs。
"""
from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PLAYER = ROOT / "frontend/src/pages/Player.tsx"
INTERP = ROOT / "frontend/src/lib/interp.ts"
BUILDER = ROOT / "tools/build_pose_warped_frames.py"
OUT = ROOT / "verify/out/audit/p1-4-static-report.json"


def main() -> int:
    p = PLAYER.read_text(encoding="utf-8")
    i = INTERP.read_text(encoding="utf-8")
    b = BUILDER.read_text(encoding="utf-8")
    checks: list[dict] = []

    def expect(name: str, ok: bool, negative: str) -> None:
        checks.append({"name": name, "pass": bool(ok), "negative_control": negative})

    expect("interp.ts 导出位姿感知插值", "export function viewBlendByAzimuth(" in i
           and "export function azimuthAt(" in i,
           "删掉导出、Player 仍调 viewBlend 必须红")
    expect("角度插值按真实角距算 alpha", "const span = Math.max(a1 - a0, 1e-6)" in i
           and "(clamped - a0) / span" in i,
           "改回等分索引 alpha 时非等间隔单测必须红")
    expect("环形末段终点取 az0+360（非写死 360）", "azimuths[0] + 360" in i
           and "theta + 360" in i,
           "写死 360 会让 315°→0° 段 alpha 越界，单测必须红")
    expect("位姿契约非法时回退等间隔", "return fallback;" in i
           and "a <= azimuths[i - 1]" in i,
           "删掉校验会让乱序位姿产生错误视角，单测必须红")
    expect("Player 的视角轴调用位姿插值", "viewBlendByAzimuth(viewC, total, azs)" in p
           and "dbg.forceUniformAzimuth ? null : viewAzimuthsRef.current" in p,
           "改回 viewBlend(viewC,total) 必须红")
    expect("Player 解析 manifest.view_details.azimuth_deg", "d.azimuth_deg ?? d.azimuth" in p
           and "viewAzimuthsRef.current =" in p,
           "不读方位角、只读 index 必须红")
    expect("Player 提供 forceUniformAzimuth 阴性对照开关", "forceUniformAzimuth?: boolean" in p
           and "!dbg.forceUniformAzimuth" in p,
           "开关失效时无法证明位姿被消费，必须红")
    expect("视角读数按真实方位角显示", "azimuthAt(view, viewAzimuthsRef.current)" in p
           and '" · 位姿"' in p,
           "改回 Math.round(view*360) 且去掉标记必须红")
    expect("16 视角动态时间窗（驻留不破 48 上限）",
           "Math.floor(FRAME_CACHE_MAX / Math.max(1, m.views))" in p
           and "Math.min(\n        FRAME_WINDOW_AFTER" in p
           and "started >= prefetch" in p,
           "沿用固定 5 时刻窗口会让 16 视角一次要 80 张，cachePeak 必须红")
    expect("Manifest 类型声明位姿契约字段", "azimuth_deg?: number" in p
           and "synthetic?: boolean" in p and "cameras_file?: string | null" in p
           and "video?: string" in p,
           "类型缺字段会让帧矩阵 view_details 校验失败，必须红")
    expect("生成工具落逐帧 COLMAP 位姿 + 合成标记",
           "def parse_poses(" in b and "def build_view_details(" in b
           and '"synthetic": True' in b and '"cameras_file": "poses.json"' in b,
           "只做 16 视角不落位姿等于 P1-4 只做一半，必须红")
    expect("生成工具如实标注光流局限", "无法恢复遮挡与大视差" in b,
           "删掉 caveat 会把近似视角误报为几何精确，必须红")
    expect("interp.ts 导出双影暴露压缩函数", "export const VIEW_WEIGHT_K = 6" in i
           and "export function sharpenViewAlpha(" in i
           and "k <= 0" in i,
           "k=0 不退化为线性时阴性对照开关失效，必须红")
    expect("Player 帧矩阵用压缩后的视角权重", "sharpenViewAlpha(alpha)" in p
           and "ctx.globalAlpha = viewAlpha;" in p
           and "viewAlpha.toFixed(4)" in p,
           "改回线性 alpha 或漏进 drawKey，双影暴露/脏帧判定必须红")
    expect("Player 提供 forceLinearViewWeight 阴性对照开关",
           "forceLinearViewWeight?: boolean" in p and "dbg.forceLinearViewWeight" in p,
           "开关失效时无法证明 sigmoid 生效，必须红")
    expect("生成工具支持把位姿回灌主资产（不产生伪影帧）",
           "--attach-main" in b and "def attach_main(" in b and '"enabled": False' in b,
           "只留实验资产、主资产没有位姿等于 P1-4 没落到默认路径，必须红")

    passed = sum(1 for c in checks if c["pass"])
    payload = {"checks": checks, "pass": passed, "fail": len(checks) - passed}
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    for c in checks:
        print(("PASS" if c["pass"] else "FAIL"), c["name"])
    print(f"\n{passed}/{len(checks)} PASS；阴性对照要求见 {OUT}")
    return 0 if payload["fail"] == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
