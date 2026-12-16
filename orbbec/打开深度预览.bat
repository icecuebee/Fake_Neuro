@echo off
setlocal
cd /d "%~dp0astrasdk\AstraSDK-0.5.0-20160426T102744Z-vs2015-win64\bin"
if not exist "SimpleDepthViewer-SFML.exe" goto MISSING

echo Opening depth preview window...
start "" "SimpleDepthViewer-SFML.exe"
exit /b 0

:MISSING
echo.
echo [!] SimpleDepthViewer-SFML.exe not found.
echo     The Astra SDK folder is missing or moved.
echo.
pause
exit /b 1
