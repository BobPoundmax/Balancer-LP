@echo off
setlocal
set ROOT=%~dp0
cd /d "%ROOT%"

echo ============================================
echo   Balancer LP Bot - Start all services
echo ============================================
echo.

if not exist "node_modules" (
  echo Installing dependencies...
  call npm install
  if errorlevel 1 (
    echo npm install failed.
    pause
    exit /b 1
  )
  echo.
)

echo Prerequisites:
echo   - PostgreSQL and Redis must be running.
echo   - If using Docker: run start-docker.bat first.
echo   - Ensure .env exists with DATABASE_URL and REDIS_URL.
echo.

set DO_MIGRATE=0
if /i "%1"=="migrate" set DO_MIGRATE=1
if "%DO_MIGRATE%"=="1" (
  echo Running db:migrate and db:seed...
  call npm run db:migrate
  if errorlevel 1 (
    echo db:migrate failed. Check DATABASE_URL and that PostgreSQL is running.
    pause
    exit /b 1
  )
  call npm run db:seed
  if errorlevel 1 (
    echo db:seed failed.
    pause
    exit /b 1
  )
  echo.
)

echo Starting 5 services in new windows...
echo.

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
echo ============================================
echo   All 5 windows started.
echo ============================================
echo   API:    http://localhost:3001
echo   Web:    http://localhost:3000
echo.
echo   To stop: run stop.bat (stops API and Web).
echo   Price Engine, Strategy Engine, Execution Worker: close their windows manually.
echo ============================================
echo.
pause
endlocal
