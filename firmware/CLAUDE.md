# firmware/

The microcontroller side of the app <-> boat link. Not the boat's navigation firmware (that
lives in the boat repo). Plan (docs/PLAN.md 4.7): first a stand-in "boat" on the D1 mini for
wired USB tests (milestone M10), then a BLE link library for the boat firmware (like
BacteriaSensor in the sensor rig), tested on the ESP32-S3-DevKitC, used on the Nano ESP32.
Nothing here until the protocol is agreed (M9).

## Boards
- `d1_mini` (default): Wemos D1 mini clone, ESP8266, same board as the sensor test rig. Most
  hardware testing. **It has no Bluetooth.**
- `esp32s3_devkitc`: ESP32-S3-DevKitC-1, same chip as the Nano ESP32. BLE testing when it
  arrives. Board id assumes the N8 module; change the flash size for other modules.
- `nano_esp32`: Arduino Nano ESP32 (ESP32-S3), the final target, Bluetooth LE.

## Commands (run in this folder)
- Build: `pio run` (D1 mini) / `pio run -e esp32s3_devkitc` / `pio run -e nano_esp32`.
  If `pio` is not on PATH it is at
  `%USERPROFILE%\.platformio\penv\Scripts\pio.exe`.
- Unit tests: `pio test -e native`. Needs gcc on PATH (WinLibs in
  `%LOCALAPPDATA%\Programs\winlibs\mingw64\bin` on this PC).
- Upload / monitor (`pio run -t upload`, `pio device monitor`): only when asked. They take the
  COM port and talk to real hardware.

## Rules
- docs/PROTOCOL.md (v1, agreed) is the contract. The boat-side library BoatLink (section 12)
  is written when the user asks.
- Keep it readable for C programmers: plain C style, few C++ features, short comments on
  ESP-specific calls.
- Board `#if`s in as few places as possible; the ESP8266 has no FPU and ~80 kB RAM.
- `.pio/` is build output. Never edit it.
