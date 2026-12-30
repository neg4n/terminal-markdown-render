@echo off
rem Builds the Windows shim and its harness into packages\tmdr-native\build\windows. Needs Visual Studio's C++ tools.
setlocal
cd /d "%~dp0..\.."
powershell -NoProfile -ExecutionPolicy Bypass -File shim\windows\webview2.ps1 || exit /b 1
if not defined VCINSTALLDIR for /f "usebackq delims=" %%i in (`"%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath`) do call "%%i\VC\Auxiliary\Build\vcvars64.bat" >nul
set OUT=build\windows
if not exist %OUT% mkdir %OUT%
set FLAGS=/nologo /c /O2 /MT /W4 /WX /utf-8 /D_CRT_SECURE_NO_WARNINGS /Fo%OUT%\ /external:W0 /external:I gen\webview2\build\native\include
cl %FLAGS% /std:c11 shim\events.c shim\frame.c || exit /b 1
cl %FLAGS% /std:c++20 /EHsc shim\windows\loop.cpp shim\windows\plat.cpp shim\windows\web.cpp shim\windows\harness.cpp || exit /b 1
link /nologo /OUT:%OUT%\harness.exe %OUT%\events.obj %OUT%\frame.obj %OUT%\loop.obj %OUT%\plat.obj %OUT%\web.obj %OUT%\harness.obj ^
  /LIBPATH:gen\webview2\build\native\x64 WebView2LoaderStatic.lib advapi32.lib ole32.lib shell32.lib shlwapi.lib urlmon.lib user32.lib version.lib windowscodecs.lib ws2_32.lib || exit /b 1
if not "%1"=="probe" exit /b 0
cl /nologo /O2 /MT /std:c++20 /EHsc /external:W0 /external:I gen\webview2\build\native\include shim\windows\probe.cpp /Fo%OUT%\ /Fe%OUT%\probe.exe ^
  /link /LIBPATH:gen\webview2\build\native\x64 WebView2LoaderStatic.lib advapi32.lib CoreMessaging.lib d3d11.lib dxgi.lib ole32.lib user32.lib version.lib windowsapp.lib || exit /b 1
