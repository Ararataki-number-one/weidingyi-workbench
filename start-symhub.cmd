@echo off
setlocal
cd /d "%~dp0"
set "SYM_PORT=4318"
if not "%PORT%"=="" set "SYM_PORT=%PORT%"
echo Starting SymHub Workbench on http://127.0.0.1:%SYM_PORT% ...
start "" /b cmd /c "timeout /t 2 /nobreak >nul && start http://127.0.0.1:%SYM_PORT%"
node server\index.mjs
endlocal
