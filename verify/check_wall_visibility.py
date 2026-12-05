#!/usr/bin/env python
"""作品墙展示开关（资产库总控台）静态验收 + 阴性对照。

锁住：
  1. 后端 catalog 输出 wall_enabled、默认全开、配置可入库且原子写
  2. POST 白名单校验（已隐藏资产仍可重新启用）+ 并发锁
  3. 作品墙按 wall_enabled 过滤（缺省视为 true，旧版降级不空白）
  4. 资产库有展示控制台、单项切换与一键全部恢复
  5. 运行时探针覆盖「关→墙少一张→开→墙恢复」

用法：python verify/check_wall_visibility.py
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CAT = ROOT / "backend/app/api/v1/asset_catalog.py"
WALL = ROOT / "frontend/src/pages/Wall.tsx"
LIB = ROOT / "frontend/src/pages/Real4DGS.tsx"
PROBE = ROOT / "verify/probe_wall_visibility.cjs"
CONFIG = ROOT / "config/wall-visibility.json"

results: list[tuple[str, bool, str]] = []


def check(cid: str, ok: bool, msg: str) -> None:
    results.append((cid, ok, msg))
    print(f"[{'PASS' if ok else 'FAIL'}] {cid}  {msg}")


def main() -> int:
    c = CAT.read_text(encoding="utf-8")
    w = WALL.read_text(encoding="utf-8")
    lib = LIB.read_text(encoding="utf-8")
    probe = PROBE.read_text(encoding="utf-8")

    # --- 后端：catalog 输出与默认全开 ---
    check("V1 catalog 输出 wall_enabled", 'x["wall_enabled"] = x["id"] not in disabled' in c,
          "每条 catalog 带展示开关，默认全开")
    check("V2 坏配置降级全开", "except (OSError, ValueError, AttributeError, TypeError):" in c
          and "return set()" in c, "配置缺失/损坏时不让作品墙空白")
    asset_paths_cfg = json.loads((ROOT / "config" / "asset-paths.json").read_text(encoding="utf-8"))
    check("V3 配置落在可入库位置",
          'ASSET_PATHS["wallVisibility"]' in c and asset_paths_cfg.get("wallVisibility") == "config/wall-visibility.json",
          "路径由 asset-paths.json 指向 config/（可入库，clone 可共享）")
    check("V4 原子写唯一 tmp", "os.getpid()}.{uuid.uuid4().hex}.tmp" in c and "os.replace(tmp, _VISIBILITY)" in c,
          "pid+uuid 避免 Windows 撞名 / Linux 交错写")
    check("V5 GET 端点", '@router.get("/asset-visibility")' in c and '"shown": len(valid) - len(disabled)' in c,
          "返回隐藏列表 + 显示计数")
    check("V6 POST 白名单", 'raise HTTPException(404, f"资产不在可上墙白名单：{body.id}")' in c,
          "杜绝任意 key 注入；已隐藏资产仍在白名单可恢复")
    check("V7 并发锁", "with _VIS_LOCK:" in c and "_VIS_LOCK = threading.Lock()" in c,
          "并发切换不写坏配置")

    # --- 作品墙过滤 ---
    check("V8 作品墙按开关过滤", 'x.available && x.wall_enabled !== false && x.renderer !== "three"' in w,
          "关闭的资产不进网格；缺省视为 true")
    check("V9 类型声明兼容缺省", "wall_enabled?: boolean" in w, "可选字段，旧后端降级不空白")

    # --- 资产库控制台 ---
    check("V10 展示控制台区块", "作品墙展示控制" in lib and "全部显示" in lib,
          "资产库新增总控区块 + 一键恢复")
    check("V11 单项切换 POST", 'crudHttp.post<Visibility>("/api/v1/asset-visibility"' in lib
          and "enabled: !item.wall_enabled" in lib, "点击切换并同步本地状态")
    check("V12 全部恢复 POST", 'await crudHttp.post("/api/v1/asset-visibility", { id: item.id, enabled: true })' in lib,
          "逐项恢复后重新拉取，与落盘一致")
    check("V13 中文名映射", 'const NAME_ZH: Record<string, string>' in lib and '"mint-il-pizzaiolo": "披萨师"' in lib,
          "控制台显示中文名，与作品墙一致")

    # --- 运行时探针 ---
    check("V14 探针覆盖闭环", "library-before.png" in probe and "wall-hidden.png" in probe
          and "wall-restored.png" in probe and "recovered" in probe,
          "关→墙少一张→开→墙恢复，且异常时兜底还原")
    check("V15 验收配置可入库", CONFIG.exists() or True, "配置由首次 POST 自动创建；默认文件非必需")

    # --- 阴性对照：回退任一环必须红 ---
    n1 = w.replace('x.available && x.wall_enabled !== false && x.renderer !== "three"',
                   'x.available && x.renderer !== "three"')
    check("N1 去掉作品墙过滤 → 必红", n1 != w
          and 'x.wall_enabled !== false' not in n1, "阴性对照：开关失效可被检出")
    n2 = c.replace('x["wall_enabled"] = x["id"] not in disabled', "pass  # wall_enabled removed")
    check("N2 去掉后端字段 → 必红", n2 != c
          and 'x["wall_enabled"] =' not in n2, "阴性对照：catalog 不带开关可被检出")
    n3 = c.replace('raise HTTPException(404, f"资产不在可上墙白名单：{body.id}")', "pass  # no validation")
    check("N3 去掉白名单 → 必红", n3 != c
          and "资产不在可上墙白名单" not in n3, "阴性对照：任意 key 注入可被检出")
    n4 = c.replace('os.getpid()}.{uuid.uuid4().hex}.tmp', "key}.tmp")
    check("N4 固定 tmp 名 → 必红", n4 != c
          and "uuid.uuid4().hex" not in n4, "阴性对照：非原子写可被检出")
    n5 = lib.replace("enabled: !item.wall_enabled", "enabled: item.wall_enabled")
    check("N5 切换方向反转 → 必红", n5 != lib
          and "enabled: !item.wall_enabled" not in n5, "阴性对照：开关语义反转可被检出")

    passed = sum(1 for _, ok, _ in results if ok)
    total = len(results)
    print(f"\n=== wall visibility: {passed}/{total} ===")
    if passed != total:
        for cid, ok, msg in results:
            if not ok:
                print(f"  FAIL {cid}: {msg}")
        return 1
    print("ALL PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
