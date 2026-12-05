"""资产路径唯一真源：config/asset-paths.json + WEB4D_* 环境变量覆盖。

目的：模型/4DV/Gracia/提交状态可以换盘、迁目录，但代码不再写死路径。
约束：
- 相对路径一律相对仓库根解析；绝对路径原样使用。
- 关键根用 sentinel 校验（models/4DGS、viewer-4dv.json、mint-assets.json），
  路径写错时启动即报错，不静默回退到默认目录。
- submissions 允许不存在（首次启动初始化）；wallVisibility 缺失维持“全部显示”的既有语义。
"""
from __future__ import annotations

import json
import os
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[3]
CONFIG_FILE = Path(os.environ.get("WEB4D_ASSET_CONFIG") or (PROJECT_ROOT / "config" / "asset-paths.json"))
if not CONFIG_FILE.is_absolute():
    CONFIG_FILE = PROJECT_ROOT / CONFIG_FILE

_DEFAULTS = {
    "models": "models",
    "dv": "models/sources/4dv",
    "gracia": "models/sources/gracia",
    "submissions": "models/state/submissions",
    "wallVisibility": "config/wall-visibility.json",
    "previews": "frontend/public/previews",
    "public": "frontend/public",
}
_ENV = {
    "models": "WEB4D_MODELS_DIR",
    "dv": "WEB4D_DV_DIR",
    "gracia": "WEB4D_GRACIA_DIR",
    "submissions": "WEB4D_SUBMISSIONS_DIR",
    "wallVisibility": "WEB4D_WALL_VISIBILITY_FILE",
    "previews": "WEB4D_PREVIEWS_DIR",
    "public": "WEB4D_PUBLIC_DIR",
}


def _resolve(raw: str) -> Path:
    p = Path(raw)
    return p if p.is_absolute() else PROJECT_ROOT / p


def load_asset_paths(validate: bool = True) -> dict[str, Path]:
    try:
        raw = json.loads(CONFIG_FILE.read_text(encoding="utf-8"))
    except FileNotFoundError as e:
        raise RuntimeError(f"资产路径配置不存在：{CONFIG_FILE}") from e
    except ValueError as e:
        raise RuntimeError(f"资产路径配置不是合法 JSON：{CONFIG_FILE}（{e}）") from e
    if not isinstance(raw, dict):
        raise RuntimeError(f"资产路径配置必须是对象：{CONFIG_FILE}")

    out: dict[str, Path] = {}
    for key, default in _DEFAULTS.items():
        value = os.environ.get(_ENV[key]) or raw.get(key) or default
        if not isinstance(value, str) or not value.strip():
            raise RuntimeError(f"资产路径 {key} 非法：{value!r}（配置 {CONFIG_FILE}）")
        out[key] = _resolve(value)

    if validate:
        checks = [
            ("models", out["models"] / "4DGS", "dir"),
            ("dv", out["dv"] / "api" / "v1" / "viewer-4dv.json", "file"),
            ("gracia", out["gracia"] / "mint-assets.json", "file"),
            ("public", out["public"], "dir"),
        ]
        for key, path, kind in checks:
            ok = path.is_dir() if kind == "dir" else path.is_file()
            if not ok:
                raise RuntimeError(
                    f"资产路径 {key} 指向无效位置：{path}（期望 {kind}；配置 {CONFIG_FILE}）"
                )
        if not out["submissions"].is_dir():
            print(f"[asset-paths] 提交状态目录不存在，将初始化：{out['submissions']}")
    return out


ASSET_PATHS = load_asset_paths()
