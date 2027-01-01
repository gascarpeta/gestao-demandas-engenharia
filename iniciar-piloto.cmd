@echo off
rem Prepara a configuração local e inicia o sistema e o banco de dados.
cd /d "%~dp0"
node tools\setup-local.cjs
if errorlevel 1 exit /b %errorlevel%
docker compose stop piloto
if errorlevel 1 exit /b %errorlevel%
docker compose up -d --build
if errorlevel 1 exit /b %errorlevel%
echo Acesse http://127.0.0.1:8789
pause
