# BoatLink

The boat's link to the companion app: Bluetooth LE, protocol v1 (`docs/PROTOCOL.md` in the app
repository). BoatLink keeps the safety rules (arm / start / disarm / E-stop), stores the route,
records every mission on the SD card and runs the bacteria sensor for the app. Your boat code
drives the boat and tells BoatLink where it is.

**You only work with one file: `src/BoatLink.h`.** It has the settings at the top and every
function you can call, with a comment for each. Everything in `src/internal/` is the protocol
and storage code; you never need to open or change it.

## Install

**PlatformIO:** copy the `BoatLink` folder **and** the `BacteriaSensor` folder into your
project's `lib/` folder. Board: an ESP32 with Bluetooth LE (ESP32-S3; tested on the
ESP32-S3-DevKitC, `framework = arduino`, ESP32 Arduino core 3.3 or newer). Nothing else to
install: Bluetooth, the SD card and the flash file system come with the ESP32 Arduino core.

## Set up (once)

1. `src/BoatLink.h`, section **1. SETTINGS**: the SD card pins (`BOATLINK_SD_CS`, `_MOSI`,
   `_SCK` (the module's CLK), `_MISO`) and the board name. Leave `BOATLINK_NAME` ("Sentinel")
   and `BOATLINK_KEY` as they are: the app looks for that name and knows that key.
2. `BacteriaSensor.h`: its LED and I2C pins (see its README).
3. SD card: FAT32, at most 32 GB. The card holds the only complete record of a mission, so
   without a working card the boat refuses to arm.

The settings can also be set in `platformio.ini` (`-D BOATLINK_SD_CS=39` and so on), as the
bench project in this repository does.

## Use

```cpp
#include "BoatLink.h"

void setup() {
    Serial.begin(115200);                    // BoatLink prints its debug lines here
    boatlink_begin();                        // also starts BacteriaSensor and the SD card
}

void loop() {
    boatlink_update();                       // EVERY loop; keep loop() fast (well under 50 ms)

    if (gps_has_new_fix()) {
        boatlink_set_position(lat, lon, true);
        boatlink_set_gps_time(gps_utc_ms);
    }
    boatlink_set_motion(heading_deg, speed_mps);   // -1 = unknown
    boatlink_set_battery(battery_pct);             // -1 = unknown

    if (!boatlink_may_drive()) {             // not on a mission, E-stop, geofence, ...
        motors_off();
        return;
    }
    const boatlink_route_t *route = boatlink_route();
    int target = boatlink_target();          // 0 .. n_wp-1 a waypoint, n_wp the end point
    drive_towards(target == route->n_wp ? route->end : route->wp[target]);
    if (reached(target)) {
        if (target == route->n_wp) boatlink_mission_done();   // disarms, closes the run
        else boatlink_set_target(target + 1);
    }
}
```

A full example with sampling is in `examples/boat_main.cpp`.

### Boat settings the app may change

Whole numbers the app shows in a "Boat settings" box and may change while connected, also on
a mission (PROTOCOL.md 5.4). Declare them in `setup()` before `boatlink_begin()`, read them
where you use them:

```cpp
boatlink_add_setting("motor_pct", 0, 100, 50);   // name (a-z 0-9 _, unit at the end), min, max, value
...
int pct = boatlink_setting("motor_pct");          // the app may have changed it
```

At most 8, kept until restart. `bench_firmware/` (the bench demo) uses three.

### Motor test from the app

`boatlink_allow_motor_test()` in `setup()` offers the app's Left / Right / Off buttons
(PROTOCOL.md 5.5). `boatlink_motor_test()` returns 0 (none), 1 (left) or 2 (right): run only
that motor, gently. BoatLink allows it only while disarmed and ends it after 20 s, on any mode
change, E-stop or when the app disconnects.

## The rules (BoatLink keeps them)

- The boat starts up **disarmed** and may only drive while `boatlink_may_drive()` is true
  (mode MISSION). Check it every loop and turn the motors off the moment it is false.
- Only the app arms and starts. **Losing Bluetooth changes nothing**: a mission goes on and is
  recorded on the SD card.
- **E-stop** works at any time, also from an app that has not signed in. BoatLink notices it in
  the Bluetooth receive handler, so `boatlink_may_drive()` is false even before the next loop.
- Outside the geofence (with a GPS fix, on a mission): stopped, event "fence".
- Your own stop (a switch, GPS lost, no SD card on a mission, ...): `boatlink_stop("why")`.
- Never call blocking BacteriaSensor functions (`bacteria_run_test()` and so on) on a mission:
  sample with `boatlink_take_sample()` / `boatlink_sample_done()`.

## What goes where

| | Where |
|---|---|
| Route | flash (`/boatlink_route.txt`), kept after a restart. LittleFS partition `BOATLINK_FS_PARTITION`: `ffat` on the Nano ESP32 (its table has no `spiffs`), else `spiffs`; the same as BacteriaSensor's |
| Runs | SD card, `/runs/<id>.jsonl`, one line per message, flushed every second |
| Run list | SD card, `/runs/index.jsonl` (unfinished runs are added at the next start) |
| Run counter (no clock) | flash (`/boatlink_runs.txt`) |
| Calibration | flash (BacteriaSensor's `/cal.bin`) |

## Debug output

With `BOATLINK_DEBUG 1` every line to (`>`) and from (`<`) the app is printed on `Serial`,
except the frequent ones (telemetry, readings, calibration points) and run downloads.
`BOATLINK_DEBUG 2` prints telemetry too; `0` prints only start-up messages.

## Limits (proof of concept)

- One app at a time. A second one is disconnected.
- No Bluetooth pairing: the shared key keeps out strangers with a phone app, not someone who
  has read this code (`docs/PROTOCOL.md` section 4).
- A sensor that was not found at start-up is not looked for again until the board restarts.
- Route size is only limited by memory (8 bytes per point).

## Tests

`pio test -e native` (in the firmware project) runs the library on the PC with a fake board:
the protocol's test values, the session and key, route upload, arm / start / E-stop rules,
run files, the index and downloads, bad input.
