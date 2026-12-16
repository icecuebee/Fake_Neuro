@echo off
setlocal
cd /d "%~dp0"

set SDK=K:\study\AAAmuln\orbbec\astrasdk\AstraSDK-0.5.0-20160426T102744Z-vs2015-win64
set VCVARS=C:\Program Files\Microsoft Visual Studio\2022\Community\VC\Auxiliary\Build\vcvars64.bat

call "%VCVARS%"
if errorlevel 1 goto NOVC

cl /nologo /O2 /W3 /utf-8 /I"%SDK%\include" main.c /Fe:depth_probe.exe /link /LIBPATH:"%SDK%\lib" astra.lib astra_core.lib astra_core_api.lib
if errorlevel 1 goto NOBUILD

echo.
echo Built: %~dp0depth_probe.exe
exit /b 0

:NOVC
echo [!] vcvars64.bat not found.
exit /b 1

:NOBUILD
echo [!] compile failed.
exit /b 1

