@echo off
cd /d "%~dp0"
node scripts/creator-studio.mjs
if errorlevel 1 pause
