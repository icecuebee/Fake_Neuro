@echo off
setlocal
cd /d "%~dp0"
chcp 65001 >nul
set PYTHONUTF8=1
python -B -X utf8 tools\live-preview.py --joint --voice-only
if errorlevel 1 pause
