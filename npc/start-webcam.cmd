@echo off
setlocal
cd /d "%~dp0"
python -B -X utf8 start-joint.py --webcam --player ".." %*
if errorlevel 1 pause
