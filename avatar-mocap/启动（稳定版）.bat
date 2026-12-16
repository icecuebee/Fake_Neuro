@echo off
setlocal
cd /d "%~dp0"
set "TMPDIR=%~dp0..\.tmp"
if not exist "%TMPDIR%" mkdir "%TMPDIR%"
set "TEMP=%TMPDIR%"
set "TMP=%TMPDIR%"


where node >nul 2>nul
if errorlevel 1 goto NONODE
if not exist "node_modules" call npm install --no-audit --no-fund
if errorlevel 1 goto FAIL

echo Building a stable copy (no hot reload, no auto refresh)...
call npm run build
if errorlevel 1 goto FAIL

start "her-eyes-bridge" cmd /k node bridge\server.mjs
timeout /t 2 >nul
start "her-eyes-3-depth" tools\run-depth.cmd
start "her-eyes-4-realsense" tools\run-realsense-depth.cmd
timeout /t 1 >nul
start "her-eyes-preview" cmd /k npm run preview -- --port 4173
timeout /t 5 >nul
start "" "http://localhost:4173"
echo.
echo Stable version is running at http://localhost:4173
echo Keep the three "her-eyes" windows open.
timeout /t 15 >nul
exit /b 0

:NONODE
echo [!] Node.js not found: https://nodejs.org
pause
exit /b 1

:FAIL
echo [!] Build failed. Please screenshot this window.
pause
exit /b 1

