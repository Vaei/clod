@echo off
rem Installs the newest Clod build and starts it. Run with Clod closed.
setlocal
cd /d "%~dp0"

tasklist /fi "imagename eq Clod.exe" /nh | find /i "Clod.exe" >nul
if not errorlevel 1 (
  echo Clod is still running. Close it, then run this again.
  pause
  exit /b 1
)

node scripts\staged-fresh.cjs
if errorlevel 1 if exist dist-next (
  echo The staged build is older than the source; discarding it.
  rmdir /s /q dist-next
)

if exist "dist-next\win-unpacked\Clod.exe" (
  echo Installing the staged build...
  if exist dist rmdir /s /q dist
  move dist-next dist >nul
) else (
  echo Building...
  call npm install || goto failed
  call npm run package || goto failed
)

call node scripts\menu.cjs install || goto failed
start "" "dist\win-unpacked\Clod.exe"
exit /b 0

:failed
echo Update failed; see the messages above.
pause
exit /b 1
