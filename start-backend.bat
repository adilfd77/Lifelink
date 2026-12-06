@echo off
REM Starts the LifeLink API and restarts it if it ever stops.
cd /d "%~dp0"
:loop
node src/server.js
echo Server stopped. Restarting in 5 seconds...
timeout /t 5 /nobreak >nul
goto loop
