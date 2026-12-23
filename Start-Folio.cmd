@echo off
cd /d "%~dp0"
where node.exe >nul 2>nul
if errorlevel 1 (
    echo Folio needs Node.js 18 or newer. Install Node.js and try again.
    pause
    exit /b 1
)
node "%~dp0folio-local.cjs" %*
if errorlevel 1 pause
