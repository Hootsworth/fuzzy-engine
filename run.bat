@echo off
title Pixels LAN Mesh App
echo Starting Pixels P2P LAN Server...
where electron >nul 2>nul
if %errorlevel% equ 0 (
    electron .
) else (
    npx electron .
)
pause
