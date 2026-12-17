@echo off
chcp 65001 >nul
cd /d "%~dp0"
set PYTHONUTF8=1
set PY=python
where python >nul 2>nul || set PY=py
%PY% server.py --open
if errorlevel 1 (
  echo.
  echo Could not start. Python is required: https://www.python.org/downloads/
  pause
)
