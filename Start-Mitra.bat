@echo off
rem Double-click to start Mitra (all services + status screen).
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start_mitra.ps1" %*
pause
