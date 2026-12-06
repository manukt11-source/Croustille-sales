@echo off
setlocal
cd /d "%~dp0"
title Croustille - Daily Sales
echo Starting Croustille local server...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0server.ps1"
if errorlevel 1 (
    echo.
    echo Server stopped or encountered an error.
    pause
)
