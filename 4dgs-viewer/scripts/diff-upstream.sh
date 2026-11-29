#!/usr/bin/env bash
# diff-upstream.sh —— 上游漂移护栏（UPSTREAM.md §3 引用，2026-11-16 补齐落地）
#
# 作用：
#   1) 全量对比 4dgs-viewer/src 与 vendors/Visionary/src（上游锚点快照）；
#   2) 逐条差异核对 src/UPSTREAM.md §2 改动台账；
#   3) 出现「已改未录」的差异 => exit 1（回归链直接可用的阴性护栏）。
#
# 用法：
#   bash scripts/diff-upstream.sh          # 正常核对
#   bash scripts/diff-upstream.sh --quiet  # 只输出结论行
#
# 升级上游的标准动作见 src/UPSTREAM.md §3。
set -uo pipefail

cd "$(dirname "$0")/.."   # 4dgs-viewer 根目录
ME="src"
UP="../vendors/Visionary/src"
LEDGER="src/UPSTREAM.md"

if [ ! -d "$UP" ]; then
  echo "[FAIL] 找不到上游参照目录 $UP（vendors/Visionary 未克隆或被移除）"
  exit 1
fi
if [ ! -f "$LEDGER" ]; then
  echo "[FAIL] 找不到改动台账 $LEDGER"
  exit 1
fi

QUIET=0
[ "${1:-}" = "--quiet" ] && QUIET=1

up_ref="$(git -C ../vendors/Visionary rev-parse --short HEAD 2>/dev/null || echo '(vendors 快照)')"
if [ "$QUIET" -eq 0 ]; then
  echo "=== 与上游 Visionary ($up_ref) 的差异 ==="
fi

# 收集差异并归一化为本仓路径（src/...），逐条核对台账
diff -rq "$ME" "$UP" 2>/dev/null | sort > /tmp/upstream_diff.$$ || true

missing=0
total=0
while IFS= read -r line; do
  path=""
  case "$line" in
    "Files $ME/"*)
      # Files src/a/b.ts and ../vendors/Visionary/src/a/b.ts differ
      rest="${line#Files $ME/}"
      path="src/${rest%% and *}"
      ;;
    "Only in $ME: "*)
      # Only in src: name  => 顶层新增文件/目录
      name="${line#"Only in $ME: "}"
      path="src/$name"
      ;;
    "Only in $ME/"*)
      # Only in src/dir: name  => 嵌套目录新增（如 src/io: 4dgs_container.ts）
      rest="${line#"Only in $ME/"}"
      path="src/${rest/: /\/}"
      ;;
    "Only in $UP/"*)
      continue ;;                                # 上游独有文件不算我们的改动
    *)
      continue ;;
  esac
  [ -z "$path" ] && continue
  total=$((total + 1))
  if grep -qF "$path" "$LEDGER"; then
    [ "$QUIET" -eq 0 ] && echo "  [已录] $path"
  else
    echo "  [未录] $path  <-- 升级前必须先补录到 src/UPSTREAM.md §2"
    missing=$((missing + 1))
  fi
done < /tmp/upstream_diff.$$
rm -f /tmp/upstream_diff.$$

echo ""
echo "=== 结论：差异 $total 条 / 未录 $missing 条 ==="
if [ "$missing" -gt 0 ]; then
  echo "[FAIL] 存在已改未录的上游漂移，请补录 src/UPSTREAM.md §2 后重跑。"
  exit 1
fi
echo "[OK] 全部差异均已录入台账，上游升级重放不受未知改动干扰。"
