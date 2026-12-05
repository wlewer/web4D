@echo off
setlocal
rem One-click backup of the unified asset root.
rem Usage: backup-models.bat E:\backup\web4D
if "%~1"=="" (
  echo Usage: backup-models.bat TARGET_DIR
  echo Example: backup-models.bat E:\backup\web4D
  exit /b 2
)
set "ROOT=%~dp0.."
set "DST=%~1"
if not exist "%DST%" mkdir "%DST%"
robocopy "%ROOT%\models" "%DST%\models" /MIR /R:1 /W:1 /XJ
if errorlevel 8 exit /b 1
if not exist "%DST%\config" mkdir "%DST%\config"
copy /Y "%ROOT%\config\asset-paths.json" "%DST%\config\" >nul
echo Done: %DST%\models + config\asset-paths.json
