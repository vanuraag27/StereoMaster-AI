@echo off
REM AI Stereo Studio (StereoMaster AI) - Windows Desktop & Portable Installer Script
echo [1/4] Installing Node, DSP, and PySide6/Demucs Desktop dependencies...
call npm install
call npm run build
pip install -r engine\requirements.txt
pip install -r desktop\requirements_desktop.txt

echo [2/4] Building Windows Desktop Executable via PyInstaller...
pyinstaller --noconfirm packaging\stereomaster.spec

echo [3/4] Packaging Portable Zip Archive...
if not exist dist_windows mkdir dist_windows
xcopy /E /I /Y dist\AIStereoStudio dist_windows\AIStereoStudio_Portable

echo [4/4] Building Windows Installer (.exe) if Inno Setup is installed...
if exist "C:\Program Files (x86)\Inno Setup 6\ISCC.exe" (
  "C:\Program Files (x86)\Inno Setup 6\ISCC.exe" packaging\installer.iss
) else (
  echo Inno Setup 6 not found. Portable build ready in dist_windows\AIStereoStudio_Portable\
)
pause
