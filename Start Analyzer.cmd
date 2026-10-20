@echo off
setlocal
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
    py -m venv .venv
    if errorlevel 1 goto failed
)
".venv\Scripts\python.exe" -m pip install --timeout 120 -r requirements-extension.txt
if errorlevel 1 goto failed
".venv\Scripts\python.exe" -m streamlit run analyze_export.py
if errorlevel 1 goto failed
exit /b 0
:failed
echo.
echo The analyzer could not start. Read the error above and share it for help.
pause
exit /b 1
