@echo off
setlocal
echo Stopping Meridian Finance safely for LaCie drive ejection...
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0safe-stop-windows.ps1"
set "EXIT_CODE=%ERRORLEVEL%"
echo.
if not "%EXIT_CODE%"=="0" (
  echo Safe-stop exited with error code %EXIT_CODE%.
)
pause
exit /b %EXIT_CODE%
