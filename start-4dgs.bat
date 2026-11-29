@echo off
rem ===========================================================================
rem  web4D launcher - thin shell only
rem
rem  Everything that needs real logic lives in tools\dev-server.mjs, so this
rem  file can stay short, pure ASCII and CRLF. That is a hard requirement:
rem   1) Line endings MUST be CRLF. cmd.exe does not treat a bare LF as a line
rem      break, so the whole file collapses into one line and gets chopped into
rem      garbage commands such as  '5001'  /  'ly)'  /  '4DV'.
rem   2) Keep this file pure ASCII. Non-ASCII text in a .bat depends on the
rem      console code page; a mismatch shifts the read pointer so a later line
rem      gets truncated. Chinese docs live in README-START.txt.
rem   3) Never put cmd metacharacters in a rem line. rem does NOT hide the
rem      ampersand, the pipe, angle brackets or the caret: the parser splits on
rem      them before rem runs, so a comment can execute a command.
rem
rem  This script used to open four console windows with start. It now runs the
rem  single-entry stack inside one window: 5180 console + 8001 backend API.
rem  The viewer / 4DV / Gracia pages are served in-process under /engine,
rem  /dv and /gracia, so no other port is opened. Multiplexed by
rem  tools\dev-server.mjs; Ctrl+C stops everything.
rem ===========================================================================
setlocal
cd /d "%~dp0"

where node >nul 2>&1
if errorlevel 1 goto :no_node

title web4D local services
node tools\dev-server.mjs %*
if errorlevel 1 goto :failed
exit /b 0

:no_node
echo.
echo   [ERROR] node.exe was not found in PATH.
echo           Install Node.js 18 or newer, then reopen this window.
echo.
pause
exit /b 1

:failed
echo.
echo   Launcher exited abnormally. Scroll up for the failing service.
echo   Chinese guide: README-START.txt
echo.
pause
exit /b 1
