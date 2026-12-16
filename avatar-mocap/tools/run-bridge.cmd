@echo off
title her-eyes-1-bridge
cd /d "%~dp0.."
echo ============================================
echo   Semantic bridge (port 8787) - keep open
echo ============================================
echo.
node bridge\server.mjs
echo.
echo [stopped] If there is red text above, screenshot it.
pause
