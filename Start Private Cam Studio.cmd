@echo off
setlocal
cd /d "%~dp0"
if not exist "node_modules\.bin\tsx.cmd" (
  echo This source checkout needs its local npm dependencies before it can run.
  pause
  exit /b 1
)
if not exist "dist\index.html" (
  echo Build the application locally first with npm run build.
  pause
  exit /b 1
)
set "CAM_STUDIO_BIND=127.0.0.1"
set "PORT=3219"
set "NODE_ENV=production"
echo Open http://127.0.0.1:3219 on this PC.
echo Close this window to stop the private studio.
node --import tsx server.ts
if errorlevel 1 pause