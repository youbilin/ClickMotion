@echo off
cd /d "%~dp0"
node apps/motion-engine/src/studio/server.mjs
if errorlevel 1 pause
