@echo off
title her-eyes-2-web
cd /d "%~dp0.."
echo ============================================
echo   Web page (port 5173) - keep open
echo ============================================
echo.
call npm run dev
echo.
echo [stopped] If there is red text above, screenshot it.
pause
