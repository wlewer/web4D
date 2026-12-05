# 资产旧路径重建：models → runtime/engine 的兼容 junction + 墙显隐 hardlink。
# 换机/重新 clone 后执行一次；只创建缺失链接，发现同名真实目录会中止，绝不覆盖数据。
# 用法：powershell -ExecutionPolicy Bypass -File scripts/relink-assets.ps1
$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$cfgPath = Join-Path $root "config\asset-paths.json"
$cfg = Get-Content $cfgPath -Raw | ConvertFrom-Json

function Resolve-Asset([string]$value, [string]$envName, [string]$fallback) {
  $raw = [Environment]::GetEnvironmentVariable($envName)
  if (-not $raw) { $raw = $value }
  if (-not $raw) { $raw = $fallback }
  if ([System.IO.Path]::IsPathRooted($raw)) { return [System.IO.Path]::GetFullPath($raw) }
  return [System.IO.Path]::GetFullPath((Join-Path $root $raw))
}

if (-not (Test-Path -LiteralPath (Join-Path $root "runtime"))) { New-Item -ItemType Directory -Path (Join-Path $root "runtime") | Out-Null }
$targets = @{
  "runtime\4dv"          = Resolve-Asset $cfg.dv "WEB4D_DV_DIR" "models/sources/4dv"
  "runtime\gracia"       = Resolve-Asset $cfg.gracia "WEB4D_GRACIA_DIR" "models/sources/gracia"
  "runtime\submissions"  = Resolve-Asset $cfg.submissions "WEB4D_SUBMISSIONS_DIR" "models/state/submissions"
}

foreach ($rel in $targets.Keys) {
  $link = Join-Path $root $rel
  $target = $targets[$rel]
  if (-not (Test-Path -LiteralPath $target)) { throw "目标不存在：$rel -> $target" }
  if (Test-Path -LiteralPath $link) {
    $item = Get-Item -LiteralPath $link -Force
    if ($item.LinkType -eq "Junction") {
      if ($item.Target -ne $target) { throw "已有 junction 指向别处：$rel -> $($item.Target)（期望 $target）" }
      Write-Host "SKIP $rel -> $target"
      continue
    }
    throw "旧路径是真实目录，拒绝覆盖：$link（请先人工确认/移走）"
  }
  New-Item -ItemType Junction -Path $link -Target $target | Out-Null
  Write-Host "LINK $rel -> $target"
}

# 引擎独立运行的 public/models：只挂 3DGS/4DGS，避免把 sources/state 带进 Vite public
$modelsRoot = Resolve-Asset $cfg.models "WEB4D_MODELS_DIR" "models"
$engineModels = Join-Path $root "engine\public\models"
if (-not (Test-Path -LiteralPath $engineModels)) { New-Item -ItemType Directory -Path $engineModels | Out-Null }
foreach ($sub in @("3DGS", "4DGS")) {
  $link = Join-Path $engineModels $sub
  $target = Join-Path $modelsRoot $sub
  if (-not (Test-Path -LiteralPath $target)) { throw "目标不存在：$link -> $target" }
  if (Test-Path -LiteralPath $link) {
    $item = Get-Item -LiteralPath $link -Force
    if ($item.LinkType -eq "Junction") {
      if ($item.Target -ne $target) { throw "已有 junction 指向别处：$link -> $($item.Target)" }
      Write-Host "SKIP $link -> $target"
      continue
    }
    throw "engine/public/models/$sub 是真实目录，拒绝覆盖：$link"
  }
  New-Item -ItemType Junction -Path $link -Target $target | Out-Null
  Write-Host "LINK $link -> $target"
}

Write-Host "完成：旧路径已指向 models；可用 verify/check_asset_paths.py 复核。"
