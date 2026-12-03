#!/usr/bin/env python
"""4D 提交功能静态契约：后端路由/转换链/目录接线 + 前端页面/菜单 + 阴性对照。"""
from __future__ import annotations
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
API = (ROOT / "backend/app/api/v1/submissions.py").read_text(encoding="utf-8")
CAT = (ROOT / "backend/app/api/v1/asset_catalog.py").read_text(encoding="utf-8")
MAIN = (ROOT / "backend/app/main.py").read_text(encoding="utf-8")
PAGE = (ROOT / "frontend/src/pages/Submit4D.tsx").read_text(encoding="utf-8")
BOOT = (ROOT / "engine/src/web4d-boot.ts").read_text(encoding="utf-8")
APP = (ROOT / "frontend/src/App.tsx").read_text(encoding="utf-8")
NAV = (ROOT / "frontend/src/layout/AppLayout.tsx").read_text(encoding="utf-8")
DOC = (ROOT / "docs/4D资产提交与多动作上传-v1.0.md").is_file()
SPEC = (ROOT / "docs/4DGS录制抽帧训练与交付规范-v1.0.md")
SPEC_TXT = SPEC.read_text(encoding="utf-8") if SPEC.is_file() else ""
REF = (ROOT / "docs/4DGS规范对照与墙内参考-v1.0.md")
REF_TXT = REF.read_text(encoding="utf-8") if REF.is_file() else ""
SUPPLIER = (ROOT / "tools/4dgs/check_supplier_delivery.py")
SUPPLIER_TXT = SUPPLIER.read_text(encoding="utf-8") if SUPPLIER.is_file() else ""

checks = [
    ("S1 后端：多文件/分组/授权/异步构建 + 发布门禁",
     all(x in API for x in ('@router.post("/submissions"', "files: list[UploadFile]", "license_ok", "frame_indexes",
                            "sequence_fit.py", "to_onnx.py", "native4d", "/submissions/{item_id}/publish", '"published": False', '"frames"', "int(frames) < 12", "fps: float"))),
    ("S2 目录：用户提交进入 asset-catalog（仅 published + 初始姿态 + 自动取景）",
     "_submissions()" in CAT and "_submissions() + _meshes" in CAT and 'it.get("published")' in CAT
     and 'q["rot"]' in CAT and '"fit": "1"' in CAT and 'q["bbox"]' in CAT),
    ("S3 路由：/api/v1/submissions 注册", "submissions.router" in MAIN),
    ("S4 前端：/submit 页面与菜单 + 预览/确认上墙 + fit/bbox",
     "Submit4D" in APP and "/submit" in APP and '"4D 资产提交"' in NAV and "选择文件夹" in PAGE
     and "动作预览与朝向纠正" in PAGE and "确认上墙" in PAGE and "publishSubmission" in PAGE
     and 'fit: "1"' in PAGE and 'q.set("bbox"' in PAGE
     and "先选一个动作文件夹" in PAGE and "点数不一致" in PAGE and "请先处理上方提示" in PAGE and "少帧不可上墙" in PAGE),
    ("S5 文档：提交/多动作说明", DOC),
    ("S6 引擎：fit=1 按真实 bbox 变换取景", "FIT_BBOX" in BOOT and "fitCamera" in BOOT and "fitPoint(POSE_MAT" in BOOT),
    ("S7 规范：录制/抽帧/训练/交付硬约束", SPEC.is_file()
     and "time_00000.ply" in SPEC_TXT and "duration = (帧数 - 1) / FPS" in SPEC_TXT
     and "点数必须完全一致" in SPEC_TXT and "BrainStem" in SPEC_TXT),
    ("S8 对照：规范性质与墙内参考路径", REF.is_file()
     and "行业标准" in REF_TXT and "BrainStem" in REF_TXT and "newjazz.json" in REF_TXT),
    ("S9 供应商自检脚本与有效 fps", SUPPLIER.is_file()
     and r"time_\d{5}" in SUPPLIER_TXT and "delivery.json" in SUPPLIER_TXT
     and "11.875" in (ROOT / "docs/供应商4DGS现状对照与交付修正-v1.0.md").read_text(encoding="utf-8")),
]
bad = [n for n, ok in checks if not ok]
print("\n".join(f"{'PASS' if ok else 'FAIL'} {n}" for n, ok in checks))
# 阴性对照：移除关键片段必须变红
print("PASS N1 阴性对照：缺 sequence_fit 必红" if "sequence_fit.py" not in API.replace("sequence_fit.py", "", 1) else "FAIL N1")
print("PASS N2 阴性对照：缺 _submissions 调用必红" if "_submissions() + _meshes" not in CAT.replace("_submissions() + _meshes", "", 1) else "FAIL N2")
print("PASS N3 阴性对照：缺 /submit 菜单必红" if '"4D 资产提交"' not in NAV.replace('"4D 资产提交"', "", 1) else "FAIL N3")
ok = not bad and all(x in API for x in ("sequence_fit.py", "to_onnx.py"))
print(f"\n{'ALL PASS' if ok else 'FAILED'}")
sys.exit(0 if ok else 1)
