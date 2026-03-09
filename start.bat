@echo off
setlocal
set ROOT=%~dp0
cd /d "%ROOT%"

echo ============================================
echo Balancer LP Bot - Local Start
echo ============================================
echo.
echo Ensure PostgreSQL and Redis are running.
echo.
echo Suggested .env values (copy to .env if needed):
echo   DATABASE_URL="postgresql://postgres:YOUR_PASSWORD@localhost:5432/balancer_lp"
echo   REDIS_URL="redis://localhost:6379"
echo   (Replace YOUR_PASSWORD with your PostgreSQL password.)
echo.

set DO_MIGRATE=0
if "%1"=="migrate" set DO_MIGRATE=1
if "%DO_MIGRATE%"=="1" (
  echo Running migrations and seed...
  call npm run db:migrate
  call npm run db:seed
  echo.
)

echo Starting services in new windows...
start "BalancerLP-API" cmd /k "cd /d ""%ROOT%"" && npm run dev:api"
timeout /t 2 /nobreak >nul
start "BalancerLP-PriceEngine" cmd /k "cd /d ""%ROOT%"" && npm run dev:price-engine"
timeout /t 1 /nobreak >nul
start "BalancerLP-StrategyEngine" cmd /k "cd /d ""%ROOT%"" && npm run dev:strategy-engine"
timeout /t 1 /nobreak >nul
start "BalancerLP-ExecutionWorker" cmd /k "cd /d ""%ROOT%"" && npm run dev:execution-worker"
timeout /t 1 /nobreak >nul
start "BalancerLP-Web" cmd /k "cd /d ""%ROOT%"" && npm run dev:web"

echo.
echo All five windows started.
echo - API: http://localhost:3001
echo - Web: http://localhost:3000
echo To stop: run stop.bat, then close the three worker windows (Price Engine, Strategy Engine, Execution Worker) if needed.
endlocal
