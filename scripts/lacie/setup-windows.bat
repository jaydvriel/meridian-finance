@echo off
setlocal
echo Launching Meridian Finance LaCie Setup...
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup-windows.ps1"
set "EXIT_CODE=%ERRORLEVEL%"
echo.
if not "%EXIT_CODE%"=="0" (
  echo Setup finished with errors ^(exit code %EXIT_CODE%^).
)
pause
exit /b %EXIT_CODE%
