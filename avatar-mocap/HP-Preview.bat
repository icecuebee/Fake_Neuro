@echo off
setlocal
cd /d "%~dp0"
if not exist "..\.tmp" mkdir "..\.tmp"
set "TEMP=%~dp0..\.tmp"
set "TMP=%TEMP%"
call npm.cmd run build
if errorlevel 1 goto fail
call npm.cmd run preview -- --host localhost --port 4174 --strictPort --open "/?cam=hp"
:fail
pause
