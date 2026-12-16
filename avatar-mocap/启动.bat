@echo off
setlocal
cd /d "%~dp0"
set "TMPDIR=%~dp0..\.tmp"
if not exist "%TMPDIR%" mkdir "%TMPDIR%"
set "TEMP=%TMPDIR%"
set "TMP=%TMPDIR%"


where node >nul 2>nul
if errorlevel 1 goto NONODE

if exist "node_modules" goto RUN

echo Installing dependencies (first run only, takes a few minutes)...
call npm install --no-audit --no-fund
if errorlevel 1 goto INSTALLFAIL

:RUN
node "tools\launch.mjs"
if errorlevel 1 goto FAIL
goto END

:NONODE
echo.
echo [!] Node.js not found.
echo     Please install Node.js 20 or newer: https://nodejs.org
echo.
pause
exit /b 1

:INSTALLFAIL
echo.
echo [!] npm install failed. Please send a screenshot of this window.
echo.
pause
exit /b 1

:FAIL
echo.
echo [!] Something went wrong. Please send a screenshot of this window.
echo.
pause
exit /b 1

:END
echo.
echo This window closes itself in 20 seconds.
echo Keep the three "her-eyes" windows open while you use the page.
timeout /t 20 >nul
exit /b 0

