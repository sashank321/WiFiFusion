@echo off
setlocal
cd /d "%~dp0"
if not exist "out\main\index.js" goto setup
if not exist "node_modules\electron\dist\electron.exe" goto setup
start "WiFiAnalyzer" "node_modules\electron\dist\electron.exe" "."
exit /b

:setup
echo This checkout needs its desktop build. Run npm ci and npm run build in this folder.
pause
exit /b 1
