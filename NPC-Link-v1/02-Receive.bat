@echo off
cd /d "%~dp0"
chcp 65001 >nul
set PYTHONUTF8=1
"runtime\python.exe" -B -X utf8 receiver.py
pause
