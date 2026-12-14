@echo off
rem Hook a video project folder up to shotlog: install-project.bat "D:\path\to\project"
setlocal
chcp 65001 >nul
node "%~dp0scripts\install-project.mjs" %*
pause
