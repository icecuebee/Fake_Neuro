@echo off
cd /d "%~dp0"
chcp 65001 >nul
set PYTHONUTF8=1
if exist "..\tools\live-preview.py" if exist "..\.pylibs\pyrealsense2" (
  python -B -X utf8 "..\tools\live-preview.py"
  pause
  exit /b
)
"runtime\python.exe" -B -X utf8 avatar-mocap\handoff\server.py --rs
pause
