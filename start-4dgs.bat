@echo off
rem ===========================================================================
rem  web4D launcher
rem
rem  HARD RULES for this file. Breaking any of them makes the window flash-close:
rem   1) Line endings MUST be CRLF. cmd.exe does not treat a bare LF as a line
rem      break, so the whole file collapses into one line and gets chopped into
rem      garbage commands such as  '5001'  /  'ly)'  /  '4DV'.
rem   2) Keep this file pure ASCII. Non-ASCII text in a .bat depends on the
rem      console code page; a mismatch silently shifts the read pointer so a
rem      later line gets truncated in the middle. Chinese docs live in
rem      README-START.txt instead, opened by the user, never executed by cmd.
rem   3) Never put cmd metacharacters in a rem line. rem does NOT hide the
rem      ampersand, the pipe, angle brackets or the caret: the parser splits on
rem      them before rem ever runs, so a comment can silently execute a command.
rem      Comments below therefore use plain wording, and nested quoting is
rem      avoided entirely by using  start /d DIR  instead of chaining cd.
rem   4) Never put round brackets inside an echo that sits in an if-block. The
rem      closing bracket terminates the block early; this only blows up on the
rem      path that is rarely taken, which is exactly how it survives testing.
rem ===========================================================================
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0"

set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"

echo ==========================================================
echo   web4D - 4D Gaussian Splatting local viewers
echo ==========================================================
echo.

rem ---------------------------- preflight: node ----------------------------
where node >nul 2>&1
if errorlevel 1 goto :no_node
for /f "delims=" %%V in ('node -v 2^>nul') do echo   node %%V found

rem ---------------------------- preflight: files ---------------------------
set "MISSING="
if not exist "%ROOT%\4dgs-viewer\node_modules\vite\bin\vite.js" set "MISSING=!MISSING! [4dgs-viewer\node_modules]"
if not exist "%ROOT%\frontend\node_modules\vite\bin\vite.js"   set "MISSING=!MISSING! [frontend\node_modules]"
if not exist "%ROOT%\4dv-local\serve.cjs"                      set "MISSING=!MISSING! [4dv-local\serve.cjs]"
if not exist "%ROOT%\gracia-local\serve.cjs"                   set "MISSING=!MISSING! [gracia-local\serve.cjs]"
if defined MISSING goto :missing

rem ---------------------------- launch services ---------------------------
echo Starting local services, bound to 127.0.0.1 only ...

call :probe 3001
if errorlevel 1 (
  start "web4D 4DGS viewer :3001" /d "%ROOT%\4dgs-viewer" cmd /k node node_modules\vite\bin\vite.js --host 127.0.0.1 --port 3001 --strictPort
) else (
  echo   [SKIP] :3001 already listening, reusing the running instance
)

call :probe 3002
if errorlevel 1 (
  start "web4D 4DV original :3002" /d "%ROOT%\4dv-local" cmd /k node serve.cjs
) else (
  echo   [SKIP] :3002 already listening, reusing the running instance
)

call :probe 3003
if errorlevel 1 (
  start "web4D Gracia :3003" /d "%ROOT%\gracia-local" cmd /k node serve.cjs
) else (
  echo   [SKIP] :3003 already listening, reusing the running instance
)

call :probe 5180
if errorlevel 1 (
  start "web4D frontend :5180" /d "%ROOT%\frontend" cmd /k node node_modules\vite\bin\vite.js --host 127.0.0.1 --port 5180 --strictPort
) else (
  echo   [SKIP] :5180 already listening, reusing the running instance
)

rem ---------------------------- wait until listening ----------------------
rem timeout.exe refuses to run when stdin is redirected, for example when this
rem script is launched by another script, so ping provides the fallback delay.
set "ROUND=0"
:wait
timeout /t 5 /nobreak >nul 2>&1
if errorlevel 1 ping -n 6 127.0.0.1 >nul 2>&1
set /a ROUND+=1
set "DOWN=0"
call :probe 3001
if errorlevel 1 set /a DOWN+=1
call :probe 3002
if errorlevel 1 set /a DOWN+=1
call :probe 3003
if errorlevel 1 set /a DOWN+=1
call :probe 5180
if errorlevel 1 set /a DOWN+=1
if !DOWN! EQU 0 goto :status
if !ROUND! LSS 4 goto :wait

:status
echo.
echo   Service status after !ROUND! wait round(s)
echo   --------------------------------------
call :row 3001 "own 4DGS viewer"
call :row 3002 "4DV original   "
call :row 3003 "Gracia original"
call :row 5180 "web4D frontend "

if !DOWN! GTR 0 (
  echo.
  echo   One or more services are NOT listening.
  echo   Its console window stays open on purpose; read the error there.
)

echo.
echo   [1] Own engine + real 4DV asset : http://127.0.0.1:3001/?model=real
echo   [2] Own engine + synthetic      : http://127.0.0.1:3001/
echo   [3] 4DV original, click Interact:
echo       http://127.0.0.1:3002/viewer/wedding?nowheel^&lang=en^&showdemo=4dv
echo   [4] Gracia original             : http://127.0.0.1:3003/
echo   [5] web4D Player, all four real assets in the main canvas:
echo       http://127.0.0.1:5180/player
echo.
echo   Close the service windows to stop everything.
echo   Chrome or Edge 113+ with WebGPU is required.
echo   Chinese guide: README-START.txt
echo.

echo Opening http://127.0.0.1:3001/?model=real in your default browser ...
start "" "http://127.0.0.1:3001/?model=real"
echo.
pause
exit /b 0

rem ===========================================================================
rem  labels
rem ===========================================================================
:probe
rem exit code 0 means something is LISTENING on the loopback port given in %1
netstat -ano | findstr /C:":%1 " | findstr /C:"LISTENING" >nul 2>&1
exit /b %errorlevel%

:row
call :probe %1
if errorlevel 1 (
  echo   [FAIL] %~2 :%1
) else (
  echo   [  OK] %~2 :%1
)
exit /b 0

:no_node
echo.
echo   [ERROR] node.exe was not found in PATH.
echo           Install Node.js 18 or newer, then reopen this window.
echo.
pause
exit /b 1

:missing
echo.
echo   [ERROR] missing dependencies:!MISSING!
echo           Run npm install inside 4dgs-viewer and again inside frontend.
echo.
pause
exit /b 1
