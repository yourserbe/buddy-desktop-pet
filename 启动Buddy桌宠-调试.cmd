@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "ELECTRON_RUN_AS_NODE="
echo ============================================
echo   Buddy Desktop Pet - Debug Launcher
echo ============================================
echo.
if not exist "node_modules\electron\dist\electron.exe" (
  echo [ERROR] Electron binary not found.
  echo Please run "npm install" in this folder first.
  echo.
  pause
  exit /b 1
)
echo Starting Buddy Pet...
echo (Close this window will NOT stop the pet; use the tray icon to exit.)
echo.
"node_modules\electron\dist\electron.exe" .
if errorlevel 1 (
  echo.
  echo [ERROR] Buddy Pet exited with an error. See messages above.
  pause
)
