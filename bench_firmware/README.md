# Bench demo firmware (Arduino Nano ESP32)

Shows the boat working on a bench, propped up and out of the water, next to the laptop running
the companion app. Everything is real except the position:

- **Real:** BoatLink (Bluetooth LE, arm / start / disarm / E-stop, route, run log on the SD
  card), the bacteria sensor (AS7341 + LEDs), the two motors (L298N), turbidity, compass,
  IMU and the GPS time.
- **Simulated:** the GPS position, heading and speed (`lib/DemoNav`). The boat is at the
  route's start. On a mission it stops, turns on the spot towards the next point, drives there
  at **3 m/s** and repeats until the end point. Then it disarms itself.
- The app is told: a note "bench demo: simulated GPS position, 3 m/s" when it connects and
  when a mission starts. Telemetry says `fix: true` while the simulated fix is on.

This is a demonstration and a starting point for the boat code, not the boat code itself.
The real boat replaces DemoNav's position with the GPS and its heading with the compass.

## What it does

| Part | Behaviour |
|---|---|
| Motors | Driving: both forward. Turning: one forward, one backward (on the spot). Off when not on a mission, while sampling, after E-stop / disarm. Power = `motor_pct` |
| Samples | Every `smp_m` metres driven: the boat stops, takes a bacteria test, then turns back to the target and drives on. Results go to the app and the SD card as usual (always "clear" without water) |
| Turbidity | Read and printed on Serial every second (`demo: turbidity 1234 mV (raw 1530)`), only while a serial monitor is open. Not sent to the app. Not calibrated |
| Compass, IMU | Raw values printed on Serial every 2 s, to show they work. Not used for driving |
| GPS | NMEA from the module. Only the time is used, and only with a fix (indoors usually none). FIX pin printed |
| Battery | Reported as unknown |

### Settings (Mission page, "Boat settings")

The app shows these while connected; type a value and press Enter. Allowed also on a mission.
Kept until the board restarts.

| Setting | Range | Default | Meaning |
|---|---|---|---|
| `motor_pct` | 0–100 | 50 | Motor power, percent (the boat is propped up: about 50 %) |
| `smp_m` | 1–500 | 10 | A sample every this many metres driven |

## Wiring

Arduino pin names (the board's labels).

| Part | Pins |
|---|---|
| BMI160, QMC5883P, AS7341 | SDA A4, SCL A5, 3V3, GND |
| Turbidity (through the signal board) | analog A7, 5 V, GND |
| GPS | module TX → D0 (RX), module RX → D1 (TX), FIX → D6, 3V3, GND |
| L298N | IN1 D5, IN2 D4, IN3 D3, IN4 D2, 12 V, GND (common with the board). ENA / ENB jumpers **on** |
| Sensor LEDs | amber A0 (D17), blue A1 (D18), 5 V |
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
   3 m/s. Every 10 m it stops and samples (LEDs flash). At the end point it disarms itself.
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

Not verified on hardware (the board is not wired yet): the QMC5883P register setup
(`src/sensors.cpp`), the motor directions, and the GPS baud rate (9600).
