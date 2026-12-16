@echo off
setlocal
cd /d "%~dp0.."
set "ROOT=%~dp0..\.."
set "OUT=%ROOT%\realsense\depth-out"
if not exist "%OUT%" mkdir "%OUT%"
echo RealSense service: depth + color (close this window to stop)
echo Color stream: http://127.0.0.1:8091/color.mjpg
python "%ROOT%\depth-tool\rs_service.py" 8091 "%OUT%"
echo.
echo [!] The service stopped. Read the message above.
pause
