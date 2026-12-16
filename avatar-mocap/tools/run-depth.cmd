@echo off
title her-eyes-3-depth
cd /d "%~dp0..\..\orbbec\astrasdk\AstraSDK-0.5.0-20160426T102744Z-vs2015-win64\bin"
echo ============================================
echo   Depth camera (Astra Pro) - keep this open
echo ============================================
echo.
if not exist "depth_probe.exe" goto MISSING
depth_probe.exe "K:\study\AAAmuln\orbbec\depth-out" 100
echo.
echo [stopped] If there is red text above, screenshot it.
pause
exit /b 0

:MISSING
echo [!] depth_probe.exe not found in this folder.
echo     Build it first: run depth-tool\build.bat
pause
exit /b 1
