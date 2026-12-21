@echo off
chcp 65001 >nul
setlocal EnableExtensions
title Установка Emberfall

echo.
echo  ==========================================
echo    Установка Emberfall
echo  ==========================================
echo.

set "INSTALL_DIR=%LOCALAPPDATA%\Emberfall"
set "ZIP_URL=https://github.com/monolit23123/emberfall/archive/refs/heads/main.zip"
set "ZIP_FILE=%TEMP%\emberfall_install.zip"
set "TMP_DIR=%TEMP%\emberfall_install_tmp"

where powershell >nul 2>nul
if errorlevel 1 (
  echo [Ошибка] PowerShell не найден. Установите PowerShell или скачайте игру вручную.
  pause
  exit /b 1
)

echo [1/4] Скачивание игры...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ProgressPreference='SilentlyContinue'; Invoke-WebRequest -Uri '%ZIP_URL%' -OutFile '%ZIP_FILE%' -UseBasicParsing"
if errorlevel 1 (
  echo [Ошибка] Не удалось скачать игру. Проверьте интернет.
  pause
  exit /b 1
)

echo [2/4] Подготовка папки...
if exist "%TMP_DIR%" rmdir /s /q "%TMP_DIR%" >nul 2>nul
mkdir "%TMP_DIR%" >nul 2>nul

echo [3/4] Распаковка...
powershell -NoProfile -ExecutionPolicy Bypass -Command "Expand-Archive -Path '%ZIP_FILE%' -DestinationPath '%TMP_DIR%' -Force"
if errorlevel 1 (
  echo [Ошибка] Не удалось распаковать архив.
  pause
  exit /b 1
)

if not exist "%INSTALL_DIR%" mkdir "%INSTALL_DIR%" >nul 2>nul
powershell -NoProfile -ExecutionPolicy Bypass -Command "$src = Get-ChildItem -Path '%TMP_DIR%' -Directory | Select-Object -First 1; if(-not $src){ throw 'source not found' }; Copy-Item -Path (Join-Path $src.FullName '*') -Destination '%INSTALL_DIR%' -Recurse -Force"

echo [4/4] Создание ярлыка...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$W=New-Object -ComObject WScript.Shell; $S=$W.CreateShortcut([Environment]::GetFolderPath('Desktop') + '\Emberfall.lnk'); $S.TargetPath='%INSTALL_DIR%\play.html'; $S.WorkingDirectory='%INSTALL_DIR%'; $S.IconLocation='shell32.dll,14'; $S.Save()"

del /q "%ZIP_FILE%" >nul 2>nul
if exist "%TMP_DIR%" rmdir /s /q "%TMP_DIR%" >nul 2>nul

echo.
echo  Готово! Emberfall установлен.
echo  Папка установки: %INSTALL_DIR%
echo  Ярлык создан на рабочем столе: Emberfall
echo.
choice /m "Запустить игру сейчас?"
if errorlevel 2 goto end
start "" "%INSTALL_DIR%\play.html"
:end
echo.
echo Можно закрыть это окно.
pause >nul