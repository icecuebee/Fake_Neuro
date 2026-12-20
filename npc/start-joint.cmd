@echo off
setlocal
cd /d "%~dp0"
if not "%~1"=="" set "NPC_PLAYER_ROOT=%~1"
python -B -X utf8 start-joint.py
if errorlevel 1 pause
