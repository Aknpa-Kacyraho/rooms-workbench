@echo off
setlocal
cd /d "%~dp0"
if not exist ".tmp" mkdir ".tmp"
set "TEMP=%CD%\.tmp"
set "TMP=%TEMP%"
if not defined ROOMS_CODEX (
  where codex.exe >nul 2>nul || for /f "usebackq delims=" %%A in (`%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe -NoProfile -Command "(Get-AppxPackage OpenAI.Codex).InstallLocation"`) do if exist "%%A\app\resources\codex.exe" set "ROOMS_CODEX=%%A\app\resources\codex.exe"
)
node src/server.ts --desktop
if errorlevel 1 pause
