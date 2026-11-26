@echo off
setlocal enabledelayedexpansion
cls
color 0a
echo --------------------------------------------
echo -    Update tool ESP32 TEF6686 FM-DX-Tuner  -
echo -    Konrad Mod v2 + NextGen HW Telemetry  -
echo --------------------------------------------
echo.
:selectCOM
echo Available COM-ports:
set "_key=HKEY_LOCAL_MACHINE\HARDWARE\DEVICEMAP\SERIALCOMM"

for /f "tokens=3 delims= " %%c in ('reg query "!_key!" 2^>NUL ^| find /v "HKEY"') do (
    set "_com_N=%%c"
    echo/!_com_N:~3! = !_com_N!
)

echo.
set /p "COM=Enter radio's COM-port number (example: 3): "

set "validCOM="
for /f "tokens=3 delims= " %%c in ('reg query "!_key!" 2^>NUL ^| find /v "HKEY"') do (
    set "_com_N=%%c"
    if /i "!_com_N:~3!"=="%COM%" set "validCOM=1"
)

if not defined validCOM (
    echo.
    echo Invalid COM-port!
    echo Please enter a valid COM-port number from the list.
    echo.
    goto selectCOM
)

:inputLoop
echo.
set "validInput="
set /p "tempInput=Does your radio need the BOOT-button held to flash? (y/N): "
if not defined tempInput set "tempInput=n"

set "userInput=!tempInput:~0,1!"
if /i "!userInput!" neq "Y" if /i "!userInput!" neq "N" (
    echo Incorrect input. Please enter 'y' or 'n'.
    goto inputLoop
)

echo.
if /i "%userInput%"=="Y" (
    echo Hold the BOOT-button on your ESP32 and press any key to start flashing...
    pause >NUL
)

echo.
echo Flashing Konrad FM-DX-Tuner (Mod v2 + NextGen HW Telemetry)...
echo Writing firmware at 921600 baud...
echo.

if exist "FM-DX-Tuner.ino.merged.bin" (
    esptool.exe --chip esp32 --port COM%COM% --baud 921600 --before default_reset --after hard_reset write_flash -z --flash_mode dio --flash_freq 80m --flash_size 4MB 0x0 "FM-DX-Tuner.ino.merged.bin"
) else (
    esptool.exe --chip esp32 --port COM%COM% --baud 921600 --before default_reset --after hard_reset write_flash -z --flash_mode dio --flash_freq 80m --flash_size 4MB 0x1000 "FM-DX-Tuner.ino.bootloader.bin" 0x8000 "FM-DX-Tuner.ino.partitions.bin" 0x10000 "FM-DX-Tuner.ino.bin"
)

if %ERRORLEVEL% neq 0 (
    echo.
    echo ------------------------------------------------------------
    echo Error uploading!
    echo Please check the COM-port and ensure ESP32 is in download mode.
    echo If auto-reset failed, hold BOOT and press EN/Reset once.
    echo ------------------------------------------------------------
    echo Press any key to exit.
    pause >NUL
    exit /b %ERRORLEVEL%
)

echo.
echo ============================================================
echo   SUCCESS! Konrad Mod v2 (NextGen HW Telemetry) flashed!
echo ============================================================
echo.
echo Press any key to close this window.
pause >NUL
endlocal
