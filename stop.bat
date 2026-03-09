@echo off
setlocal
echo ============================================
echo Balancer LP Bot - Local Stop
echo ============================================

echo Stopping API (port 3001) and Web (port 3000)...

for /f "tokens=5" %%a in ('netstat -ano ^| findstr :3001') do (
  taskkill /F /PID %%a 2>nul
)
for /f "tokens=5" %%a in ('netstat -ano ^| findstr :3000') do (
  taskkill /F /PID %%a 2>nul
)

echo Done. If Price Engine, Strategy Engine, or Execution Worker are still running, close their terminal windows manually.
endlocal
