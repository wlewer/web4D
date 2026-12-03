#!/usr/bin/env bash
# 分段流式质量门（一键跑完；有本地栈时含 GPU 运行时门）。
# 用法：bash verify/run_quality_gates.sh
# 前置：:5180/:8001 已启动（GPU 运行时门与目录接口门需要）；Python 用 .venv。
set -u
cd "$(dirname "$0")/.."

PY=.venv/Scripts/python.exe
fail=0
step() { printf '\n=== %s ===\n' "$1"; }

step "tsc: engine"
(cd engine && npx tsc -b) || fail=1

step "unit: sequence timeline"
node --experimental-strip-types verify/check_sequence_timeline.mjs || fail=1

step "contract: segment assets (onnx/motion/sidecar/manifest)"
$PY verify/check_sequence_assets.py || fail=1

step "layout: 根目录/命名/产物边界"
$PY verify/check_repo_layout.py || fail=1

step "submissions: 4D 提交契约/接线"
$PY verify/check_submission_contract.py || fail=1

step "subtitles: 双语字幕 schema/接线"
$PY verify/check_subtitles.py || fail=1

step "python: syntax"
$PY -m py_compile verify/build_4dv_sequence.py verify/clip_window_npz.py \
  verify/make_real4dgs_onnx.py verify/check_sequence_assets.py \
  verify/check_asset_catalog.py backend/app/api/v1/real4dgs.py \
  backend/app/api/v1/asset_catalog.py || fail=1

if curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:5180/ 2>/dev/null | grep -q 200; then
  step "catalog: 单一真源一致性 (+api)"
  $PY verify/check_asset_catalog.py --api http://127.0.0.1:5180 || fail=1

  step "runtime: GPU 生命周期 + 失败退避 + 恢复"
  node verify/check_sequence_runtime.cjs || fail=1

  step "runtime: 清单不可用回退（404 / 版本不符）"
  node verify/check_sequence_fallback.cjs || fail=1

  step "host UI: 精简 IA / 内嵌实验室 / 旧路由重定向"
  node verify/check_host_ui.cjs || fail=1

  step "runtime: 双语字幕（Gracia Doctor + 引擎 timtalk）"
  node verify/check_subtitles_runtime.cjs || fail=1
else
  echo "SKIP GPU 运行时门：:5180 未启动（bash start-4dgs.bat）"
fi

echo
if [ "$fail" -eq 0 ]; then echo "PASS all quality gates"; else echo "FAILED some quality gates"; fi
exit "$fail"
