@echo off
chcp 65001 >nul
title Emberfall - public link
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 goto no_node

set "TOOLS=%LOCALAPPDATA%\Emberfall"
set "CF=%TOOLS%\cloudflared.exe"

if exist "%CF%" goto have_cf
echo Скачиваю cloudflared (нужно только в первый раз)...
powershell -NoProfile -Command "New-Item -ItemType Directory -Force -Path $env:LOCALAPPDATA\Emberfall | Out-Null; Invoke-WebRequest -Uri 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe' -OutFile $env:LOCALAPPDATA\Emberfall\cloudflared.exe"
if not exist "%CF%" goto no_cf

:have_cf
netstat -ano | findstr /R /C:":3000 .*LISTENING" >nul
if not errorlevel 1 goto server_ready
start "Emberfall server" "%~dp0start-server.bat" --no-browser
echo Запускаю сервер, подождите...
timeout /t 4 /nobreak >nul

:server_ready
echo.
echo Публичная ссылка появится ниже — строка вида https://....trycloudflare.com
echo Пока это окно открыто, сайт доступен другим людям. Остановить: Ctrl+C.
echo.
"%CF%" tunnel --url http://localhost:3000 --no-autoupdate
echo.
pause
exit /b 0

:no_node
echo Node.js не найден. Установите его с https://nodejs.org (версия LTS) и запустите файл снова.
echo.
pause
exit /b 1

:no_cf
echo Не удалось скачать cloudflared. Проверьте доступ в интернет и запустите файл снова.
echo.
pause
exit /b 1
