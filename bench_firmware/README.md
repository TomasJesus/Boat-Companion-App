# Bench demo firmware (Arduino Nano ESP32)

Shows the boat working on a bench, propped up and out of the water, next to the laptop running
the companion app. Everything is real except the position:

- **Real:** BoatLink (Bluetooth LE, arm / start / disarm / E-stop, route, run log on the SD
  card), the bacteria sensor (AS7341 + LEDs), the two motors (L298N), turbidity, compass,
  IMU and the GPS time.
- **Simulated:** the GPS position, heading and speed (`lib/DemoNav`). The boat is at the
  route's start. On a mission it turns on the spot towards the next point (20°/s), speeds up
  to **3 m/s**, slows down to stop at the point (1 m/s²) and repeats until the end point.
  Then it disarms itself.
- The app is told: a note "bench demo: simulated GPS position, 3 m/s" when it connects and
  when a mission starts. Telemetry says `fix: true` while the simulated fix is on.

This is a demonstration and a starting point for the boat code, not the boat code itself.
The real boat replaces DemoNav's position with the GPS and its heading with the compass.

## What it does

| Part | Behaviour |
|---|---|
| Motors | Driving: both forward at `motor_pct`, scaled with the simulated speed. Turning: one forward, one backward (on the spot) at `turn_pct`. Every change is ramped (50 %/s), and a running motor gets at least 20 % (it does not spin below that). Ramped down while sampling and on arrival. **Off at once** on disarm, E-stop, the stop switch, the geofence or the mission end |
| Samples | Every `smp_m` metres driven: the boat slows down and stops, takes a bacteria test, then turns back to the target and drives on. Results go to the app and the SD card as usual (always "clear" without water) |
| Turbidity | Read and printed on Serial every second (`demo: turbidity 1234 mV (raw 1530)`), only while a serial monitor is open. Not sent to the app. Not calibrated |
| Compass, IMU | Raw values printed on Serial every 2 s, to show they work. Not used for driving |
| GPS | NMEA from the module. Only the time is used, and only with a fix (indoors usually none). FIX pin printed |
| Battery | Reported as unknown |

### Motor test (Mission page, "Boat settings")

**Left / Right / Off** buttons in the app run one motor forward at `motor_pct` (ramped), to
check the wiring and direction. Only while disarmed; BoatLink ends the test after 20 s, on arm,
E-stop or any mode change, and when the app disconnects (command `m_test`, PROTOCOL.md 5.5).
The pressed button is what the boat reports.

### Settings (Mission page, "Boat settings")

The app shows these while connected; type a value and press Enter. Allowed also on a mission.
Kept until the board restarts.

| Setting | Range | Default | Meaning |
|---|---|---|---|
| `motor_pct` | 20–100 | 50 | Driving power, percent (the boat is propped up: about 50 %) |
| `turn_pct` | 20–100 | 30 | Turning power, percent (pivot on the spot) |
| `smp_m` | 1–500 | 10 | A sample every this many metres driven |

## Wiring

Arduino pin names (the board's labels).

| Part | Pins |
|---|---|
| BMI160, QMC5883P, AS7341 | SDA A4, SCL A5, 3V3, GND |
| Turbidity (through the signal board) | analog A7, 5 V, GND |
| GPS | module TX → D0 (RX), module RX → D1 (TX), FIX → D6, 3V3, GND |
| L298N | IN1 D5, IN2 D4, IN3 D3, IN4 D2, 12 V, GND (common with the board). ENA / ENB jumpers **on** |
| Sensor LEDs | amber **A2** (D19), blue A1 (D18), 5 V. (A0 should work too: the fault was in software, see below). Pull-down (e.g. 10 kΩ) on each driver gate |
| SD card | CS D10, MOSI D11, MISO D12, CLK D13, 3V3, GND |
| Test buttons (to GND) | D7, D8, D9, A3 (D20), A6 (D23) |

**Motors:** IN1 / IN2 (L298N OUT1 / OUT2) = **left** motor, IN3 / IN4 (OUT3 / OUT4) = **right**
motor. "Forward" = IN1 / IN3 high. If a motor turns the wrong way, swap its two wires at the
L298N output. If the boat turns the wrong way, swap the left and right motor.

## Buttons and serial console

| Button | Console | Action |
|---|---|---|
| D7 | `s` | Sample now (on a mission the boat stops for it) |
| D8 | `n` | Skip to the next target (jumps to the current target, as if reached) |
| D9 | `x` | The boat's own stop switch → stopped (disarmed) |
| A3 | `g` | Simulated GPS fix on / off. Off on a mission → stopped ("no GPS"); off when disarmed → arming is refused (`no_fix`) |
| A6 | `o` | Outside the geofence (20 m beyond fence corner 0). On a mission → the "fence" stop. Off a mission, press again to go back to the start |
| | `?` / `h` | Status / help |

Serial: 115200 baud over USB. A status block every 2 s: mode, route, target, simulated
position / heading / phase, motors, turbidity, compass, IMU, GPS, settings.

## Demo run

1. Power the L298N (12 V) and the board (USB). Start the app with `--ble`, connect.
2. Mission page: draw or load a route, upload it. The boat appears at the route's start.
3. Arm, Start: the motors turn (pivot), then run forward while the boat moves on the map at
   up to 3 m/s. Every 10 m it slows, stops and samples (LEDs flash). At the end point it
   disarms itself.
4. Try E-stop, the buttons, and changing the settings while it runs.
5. Runs page: download the run from the boat.

## Build and test

```
cd bench_firmware
pio run                 # build for the Nano ESP32 (env nano_demo)
pio test -e native      # DemoNav unit tests on the PC (MinGW gcc on PATH)
pio run -t upload       # flash: only when you mean to (the motors may move)
```

The BoatLink and BacteriaSensor libraries come from `../firmware/lib` (`lib_extra_dirs`), so
this demo always uses the same boat-side protocol code as the real boat.

**Motor PWM:** 20 kHz (above hearing; at 1 kHz the motors whined), 10 bit. Change it with
`-D MOTOR_PWM_HZ=...` in `platformio.ini` (the L298N copes up to about 25 kHz). After a change,
check the lowest power at which the motors still start: `MOTOR_MIN_PCT` in `src/motors.h`.

**Flash storage (calibration, route):** LittleFS on the Nano ESP32's `ffat` partition (its
table has no `spiffs`, and the DFU upload never changes the table). BacteriaSensor and BoatLink
choose it by themselves on this board (`BACTERIA_FS_PARTITION`, `BOATLINK_FS_PARTITION`). The
first start after this change formats it (up to a minute); then calibrate once. The start-up
line `flash storage (ffat) ok` confirms it. The sensor starts at **128x, 100 %**
(`BACTERIA_GAIN` / `BACTERIA_LED_POWER_PCT` in `platformio.ini`).

**PWM channels:** the ESP32-S3 has 8. The Nano's boot code keeps 3 for its RGB LED fade, so
`setup()` frees them first (`free_rgb_pwm`); the motors use 4 and the sensor LEDs 2. Without
that, the amber LED (attached last) got no channel and never lit, on any pin. A start-up line
"WARNING pin N has no PWM channel" means the budget is exceeded again.

Not verified on hardware: the QMC5883P register setup (`src/sensors.cpp`), the motor
directions, and the GPS baud rate (9600).
