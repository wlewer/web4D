@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ==========================================================
echo   web4D - 4D Gaussian Splatting local viewers
echo ==========================================================
echo.
echo Starting 4 local services (bound to 127.0.0.1 only) ...
start "web4D 4DGS :3001" cmd /k "node 4dgs-viewer\node_modules\vite\bin\vite.js --host 127.0.0.1 --port 3001"
start "web4D 4DV   :3002" cmd /k "node 4dv-local\serve.cjs"
start "web4D Gracia:3003" cmd /k "node gracia-local\serve.cjs"
start "web4D Frontend :5180" cmd /k "cd /d \"%~dp0frontend\" && node \"%~dp0frontend\node_modules\vite\bin\vite.js\" --host 127.0.0.1 --port 5180"
timeout /t 6 /nobreak >nul
echo.
echo   [1] Own engine + REAL 4DV asset : http://127.0.0.1:3001/?model=real
echo   [2] Own engine + synthetic     : http://127.0.0.1:3001/
echo   [3] 4DV original (click Interact):
echo       http://127.0.0.1:3002/viewer/wedding?nowheel^&lang=en^&showdemo=4dv
echo   [4] Gracia original            : http://127.0.0.1:3003/
echo   [5] web4D Player (4DGS + 三真实资产全部内嵌主画布，不再新开标签/外部链接):
echo       前端已由本 bat 一并启动 ^(:5180^), 直接打开 /player 即可,
echo       点 "4DV 火箭（真实）" / "4DV 婚礼（真实）" / "Gracia 时装（真实）" / "自研 4DGS 引擎"
echo       四个真实渲染源均内嵌主画布；4DV 带 autostart=1 自动进真 3DGS。
echo.
echo Opening [1] in your default browser ...
start "" "http://127.0.0.1:3001/?model=real"
echo.
echo Close the 4 cmd windows to stop the services.
echo Chrome / Edge 113+ with WebGPU is required.
echo.
pause
