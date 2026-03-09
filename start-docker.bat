@echo off
setlocal
set ROOT=%~dp0
cd /d "%ROOT%"

echo ============================================
echo Balancer LP - Start PostgreSQL and Redis (Docker)
echo ============================================
echo.

where docker-compose >nul 2>nul
if errorlevel 1 (
  where docker >nul 2>nul
  if errorlevel 1 (
    echo Docker not found. Install Docker Desktop from https://www.docker.com/products/docker-desktop/
    pause
    exit /b 1
  )
  echo Using: docker compose
  docker compose up -d
) else (
  echo Using: docker-compose
  docker-compose up -d
)

if errorlevel 1 (
  echo Failed to start containers.
  pause
  exit /b 1
)

echo.
echo Waiting for Postgres and Redis to be ready...
timeout /t 5 /nobreak >nul
echo.

echo Add these lines to your .env file (in repo root) if not already set:
echo   DATABASE_URL="postgresql://postgres:postgres@localhost:5432/balancer_lp"
echo   REDIS_URL="redis://localhost:6379"
echo.
echo Then run: npm run db:migrate
echo Then run: npm run db:seed
echo Then run: start.bat
echo.
pause
endlocal
