@echo off
setlocal
title SpotyFree
rem Abre SpotyFree en Windows. Acepta las mismas opciones que servidor.py, por ejemplo: iniciar.bat --red
rem Sin acentos a proposito: la consola los puede mostrar mal.

if not exist "%~dp0servidor.py" goto incompleta

echo.
echo   Buscando Python...
set "PRUEBA=import sys; sys.exit(sys.version_info < (3, 8))"

rem Se prueba ejecutando: Windows trae un "python" falso que solo abre la Microsoft Store.
py -3 -c "%PRUEBA%" >nul 2>nul
if not errorlevel 1 (
  set "PYTHON=py -3"
  goto abrir
)
python -c "%PRUEBA%" >nul 2>nul
if not errorlevel 1 (
  set "PYTHON=python"
  goto abrir
)
goto falta

:abrir
%PYTHON% "%~dp0servidor.py" %*
if errorlevel 1 pause
exit /b

:falta
echo.
echo   No se encontro Python 3.8 o mas nuevo, que es lo unico que necesita SpotyFree.
echo.
echo   1. Entrar a https://www.python.org/downloads/ y descargar Python.
echo   2. Abrir el instalador y, en la primera pantalla, marcar "Add python.exe to PATH".
echo   3. Elegir "Install Now" y esperar a que termine.
echo   4. Volver a hacer doble clic en iniciar.bat.
echo.
echo   Al presionar una tecla se abre la pagina de descarga.
echo.
pause
start "" "https://www.python.org/downloads/"
exit /b 1

:incompleta
echo.
echo   Falta servidor.py al lado de este archivo.
echo.
echo   Si SpotyFree se descargo como ZIP, primero hay que descomprimirlo:
echo   clic derecho sobre el ZIP, "Extraer todo", y abrir iniciar.bat desde la carpeta nueva.
echo.
pause
exit /b 1
