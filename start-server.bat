@echo off
chcp 65001 >nul
title Emberfall - local server
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 goto no_node

if exist node_modules goto deps_ok
echo Установка зависимостей...
call npm install
if errorlevel 1 goto no_deps

:deps_ok
if exist public\index.html goto built
echo Сборка игры...
call npm run build

:built
echo.
echo Сервер Эмберфолл: http://localhost:3000
echo Не закрывайте это окно, пока играете онлайн. Остановить сервер: Ctrl+C.
echo.
if /i "%~1"=="--no-browser" goto run
start "" powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Seconds 2; Start-Process 'http://localhost:3000'"

:run
node server.js
echo.
pause
exit /b 0

:no_node
echo Node.js не найден. Установите его с https://nodejs.org (версия LTS) и запустите файл снова.
echo.
pause
exit /b 1

:no_deps
echo Не удалось установить зависимости. Проверьте Node.js и доступ в интернет.
echo.
pause
exit /b 1
