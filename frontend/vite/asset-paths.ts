/**
 * 资产路径唯一真源（Node 侧）：与 backend/app/core/asset_paths.py 读同一份
 * config/asset-paths.json。相对路径按仓库根解析，支持 WEB4D_* 环境变量覆盖。
 * 关键根用 sentinel 校验，写错路径直接抛错，不静默回退。
 */
import fs from "node:fs";
import path from "node:path";

const DEFAULTS = {
  models: "models",
  dv: "models/sources/4dv",
  gracia: "models/sources/gracia",
  submissions: "models/state/submissions",
  wallVisibility: "config/wall-visibility.json",
  previews: "frontend/public/previews",
  public: "frontend/public",
} as const;

type Key = keyof typeof DEFAULTS;

const ENV: Record<Key, string> = {
  models: "WEB4D_MODELS_DIR",
  dv: "WEB4D_DV_DIR",
  gracia: "WEB4D_GRACIA_DIR",
  submissions: "WEB4D_SUBMISSIONS_DIR",
  wallVisibility: "WEB4D_WALL_VISIBILITY_FILE",
  previews: "WEB4D_PREVIEWS_DIR",
  public: "WEB4D_PUBLIC_DIR",
};

export type AssetPaths = Record<Key, string>;

export function loadAssetPaths(projectRoot: string, validate = true): AssetPaths {
  const configured = process.env.WEB4D_ASSET_CONFIG || path.join(projectRoot, "config", "asset-paths.json");
  const configFile = path.isAbsolute(configured) ? configured : path.join(projectRoot, configured);
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse(fs.readFileSync(configFile, "utf8")) as Record<string, unknown>;
  } catch (e) {
    throw new Error(`资产路径配置不可读：${configFile}（${(e as Error).message}）`);
  }

  const out = {} as AssetPaths;
  for (const key of Object.keys(DEFAULTS) as Key[]) {
    const value = process.env[ENV[key]] || (raw[key] as string | undefined) || DEFAULTS[key];
    if (typeof value !== "string" || !value.trim()) {
      throw new Error(`资产路径 ${key} 非法：${String(value)}（配置 ${configFile}）`);
    }
    out[key] = path.isAbsolute(value) ? value : path.join(projectRoot, value);
  }

  if (validate) {
    const checks: [Key, string, "dir" | "file"][] = [
      ["models", path.join(out.models, "4DGS"), "dir"],
      ["dv", path.join(out.dv, "api", "v1", "viewer-4dv.json"), "file"],
      ["gracia", path.join(out.gracia, "mint-assets.json"), "file"],
      ["public", out.public, "dir"],
    ];
    for (const [key, target, kind] of checks) {
      const ok = kind === "dir" ? fs.statSync(target, { throwIfNoEntry: false })?.isDirectory() : fs.statSync(target, { throwIfNoEntry: false })?.isFile();
      if (!ok) throw new Error(`资产路径 ${key} 指向无效位置：${target}（期望 ${kind}；配置 ${configFile}）`);
    }
  }
  return out;
}
