@echo off
setlocal

cd /d "%~dp0"

if exist "%USERPROFILE%\.cargo\bin" (
  set "PATH=%USERPROFILE%\.cargo\bin;%PATH%"
)

if not exist "package.json" (
  echo package.json not found.
  exit /b 1
)

if "%~1"=="" goto dev
if /I "%~1"=="dev" goto dev
if /I "%~1"=="check" goto check
if /I "%~1"=="build" goto build
if /I "%~1"=="web" goto web

echo Usage:
echo   run-mappei.bat
echo   run-mappei.bat dev
echo   run-mappei.bat check
echo   run-mappei.bat build
echo   run-mappei.bat web
exit /b 1

:ensure_deps
if not exist "node_modules" (
  echo node_modules missing. Running npm install...
  call npm install
  if errorlevel 1 exit /b 1
)
goto :eof

:dev
call :ensure_deps
echo Starting Mappei dev app...
call npm run tauri -- dev
exit /b %errorlevel%

:check
call :ensure_deps
echo Running frontend and Rust checks...
call npm run build
if errorlevel 1 exit /b 1
pushd src-tauri
cargo check
set "RESULT=%errorlevel%"
popd
exit /b %RESULT%

:build
call :ensure_deps
echo Building production app...
call npm run tauri -- build
exit /b %errorlevel%

:web
call :ensure_deps
echo Starting Vite dev server...
call npm run dev
exit /b %errorlevel%
