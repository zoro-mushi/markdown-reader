@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 22 or newer is required.
  pause
  exit /b 1
)
if not exist node_modules\markdown-it\package.json (
  echo Missing dependencies. Run npm ci or extract the offline dependency package first.
  pause
  exit /b 1
)
node "%~dp0scripts\launcher.mjs" start --open %*
if errorlevel 1 pause
