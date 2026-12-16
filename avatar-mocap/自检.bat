@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 goto NONODE

node "tools\selfcheck.mjs"
echo.
pause
exit /b 0

:NONODE
echo.
echo [!] Node.js not found.
echo     Please install Node.js 20 or newer: https://nodejs.org
echo.
pause
exit /b 1
