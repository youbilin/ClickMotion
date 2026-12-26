@echo off
cd /d "%~dp0"
node scripts/luna-studio.mjs
if errorlevel 1 pause
