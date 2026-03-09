@echo off
setlocal
set ROOT=%~dp0
cd /d "%ROOT%"

echo Stopping PostgreSQL and Redis (Docker)...

where docker-compose >nul 2>nul
if errorlevel 1 (
  docker compose down
) else (
  docker-compose down
)

echo Done. Data is kept in Docker volumes (balancer_lp_pgdata, balancer_lp_redis).
endlocal
