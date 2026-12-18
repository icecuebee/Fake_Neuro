@echo off
REM ============================================================
REM  npc-web launcher
REM  Double-click this file to start the AI NPC web demo.
REM  Chinese docs: see README.md in this folder.
REM ============================================================
setlocal
chcp 65001 >nul 2>&1
cd /d "%~dp0"

echo.
echo  ============================================
echo   AI NPC - web demo
echo  ============================================
echo.

REM ---- check node ----
where node >nul 2>&1
if errorlevel 1 (
  echo  [X] Node.js not found.
  echo      Install Node 22 or newer, then reopen this file.
  echo      https://nodejs.org/
  echo.
  pause
  exit /b 1
)

for /f "tokens=*" %%v in ('node -v') do set NODEV=%%v
echo  [OK] Node %NODEV%

REM ---- install deps if missing ----
if not exist "node_modules\.bin\vite.cmd" (
  echo  [..] First run: installing dependencies, this takes ~1 minute...
  call npm ci --no-audit --no-fund
  if errorlevel 1 (
    echo  [X] npm ci failed. See the messages above.
    echo.
    pause
    exit /b 1
  )
)

echo.
echo  Starting dev server...
echo  Open the Local URL printed by Vite below.
echo  Keep this window open. Press Ctrl+C to stop.
echo  --------------------------------------------
echo.

set "TASK=dev"
if /i "%~1"=="demo" set "TASK=demo"
if /i "%~1"=="link" set "TASK=link"
call npm run %TASK%
set EXITCODE=%errorlevel%

echo.
if not "%EXITCODE%"=="0" (
  echo  [X] Server exited with code %EXITCODE%.
) else (
  echo  Server stopped.
)
echo.
pause
endlocal
