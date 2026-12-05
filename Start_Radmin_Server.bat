@echo off
title PvZ2 Gardendless - Radmin VPN Co-op Server
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0radmin_coop_server.ps1" -Port 25566
pause
