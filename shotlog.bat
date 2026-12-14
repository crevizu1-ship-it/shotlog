@echo off
rem shotlog viewer. Double-click, drop a project folder on it, or: shotlog.bat "D:\path\to\project"
rem Run from a project folder (or a copy made by install-project.bat) to open that project.
setlocal
chcp 65001 >nul
where node >nul 2>nul || (echo Node.js 22 이상이 필요합니다: https://nodejs.org & pause & exit /b 1)
node "%~dp0scripts\launch.mjs" %*
if errorlevel 1 pause
