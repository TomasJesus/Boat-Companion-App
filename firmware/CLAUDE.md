# firmware/

The boat side of the app <-> boat link: the **BoatLink** library (`lib/BoatLink/`, protocol v1
of docs/PROTOCOL.md over Bluetooth LE) and a bench test sketch (`src/main.cpp`) that stands in
for the boat code on the ESP32-S3 dev board. Not the boat's navigation firmware (that lives in
the boat repo and includes BoatLink like it includes BacteriaSensor). See docs/PLAN.md 4.7 / 4.8.

## Layout
- `lib/BacteriaSensor/`: the sensor library, copied from the sensor rig. Do not change it here
  without asking (its home is the rig repo); pins are set from `platformio.ini`. Changed here
  on 17 Dec 2026 (approved): `BACTERIA_FS_PARTITION` (LittleFS partition, "ffat" on the Nano
  ESP32, whose table has no "spiffs"); copy it back to the rig repo.
- `lib/BoatLink/`: `src/BoatLink.h` (settings + API, the only file the boat code needs),
  `src/BoatLink.c` (core: lines, session, commands, modes, telemetry, time),
  `src/internal/`: `bl_route` (route upload, checks, flash, geofence), `bl_runs` (SD card:
  run files, index, runs list, downloads), `bl_sensor` (BacteriaSensor for the app),
  `bl_settings` (boat settings `b_set` / `b_cfg`, PROTOCOL.md 5.4), `bl_json`; the motor
  test (`m_test`, 5.5) is in `BoatLink.c`,
  `bl_crypto` (CRC-32, HMAC-SHA256), `bl_hw.h` (portable board interface) and
  `bl_hw_arduino.cpp` (the ONLY file with Arduino / ESP-IDF calls: BLEStream, SD, LittleFS).
- `src/main.cpp`: bench sketch: fake GPS from the serial console, buttons, no motors.
- `test/test_boatlink/`: unity tests on the PC with a fake board (`fake_hw.c`: in-memory
  Bluetooth, SD, flash, clock; sensor not connected). The session tests run in order
  (35 test cases, fw `boatlink-1.2`).
- The bench demo with motors and a simulated GPS is a separate project, `../bench_firmware/`
  (Nano ESP32). It uses this `lib/` folder: a change here changes the demo too.

## Boards
- `esp32s3_devkitc` (default): ESP32-S3-DevKitC-1 clone, N16R8 module. Bench board. Pins in
  `platformio.ini` (sensor SDA 8 / SCL 9, LEDs blue 4 / amber 5, SD CS 39 / MOSI 40 / CLK 41 /
  MISO 42, buttons 6 / 7 / 15). GPIO35-37 are taken by the octal PSRAM.
- `nano_esp32`: Arduino Nano ESP32, pins as in PROTOCOL.md 10.1. Builds; not tested. Its LED
  pins are still the library defaults (D5 / D6); the boat's wiring of 15 Dec is in
  `../bench_firmware/platformio.ini` (LEDs A0 / A1, motors on D2-D5).
- The D1 mini env was removed: no Bluetooth, and the wired link was dropped (PLAN.md 4.7).

## Commands (run in this folder)
- Build: `pio run` (dev board) / `pio run -e nano_esp32`. If `pio` is not on PATH it is at
  `%USERPROFILE%\.platformio\penv\Scripts\pio.exe`.
- Unit tests: `pio test -e native`. Needs gcc on PATH (WinLibs in
  `%LOCALAPPDATA%\Programs\winlibs\mingw64\bin` on this PC).
- Upload / monitor (`pio run -t upload`, `pio device monitor`): only when asked. They take the
  COM port and talk to real hardware. Debug output is on the board's COM / UART USB port.

## Rules
- docs/PROTOCOL.md (v1, agreed) is the contract. BoatLink speaks it; the app's simulator
  (`backend/sim/`) shows the same behaviour. A change to one side is a change to both.
- Keep it readable for C programmers: plain C in the library (C++ only in
  `bl_hw_arduino.cpp` and the sketch), short comments on ESP-specific calls.
- Board-specific code only in `bl_hw_arduino.cpp`; everything else must build in the native
  tests.
- `.pio/` is build output. Never edit it.
