@echo off
setlocal
cd /d "%~dp0"
python -B -X utf8 start-joint.py --lounge --webcam
if errorlevel 1 pause
