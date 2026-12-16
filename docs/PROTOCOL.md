# Protocol v1: boat companion app ↔ boat

> **Status: agreed, 6 December 2026. `proto` = `1`.**
> This file is the contract between the companion app and the boat. To change it: change this
> file first, then both sides; a breaking change bumps `proto`. Adding an optional field does
> not.
>
> The app and its simulator speak this protocol (milestone M9). The boat side is the BoatLink
> library in `firmware/lib/BoatLink/` (M10 / M11, section 12). 7 Dec 2026: the wired USB
> serial link was dropped (Bluetooth LE only) and the ESP32-S3 dev board pins were added
> (section 10.1); no message changed. 15 Dec 2026: boat settings added (`b_set`, `b_cfg`,
> section 5.4); optional, so `proto` stays 1. 16 Dec 2026: motor test added (`m_test`,
> section 5.5, event `m_test`); optional, so `proto` stays 1.

The boat side is one C library, **BoatLink**, that the boat firmware includes, like
BacteriaSensor: one header, `boatlink_begin()` in `setup()`, `boatlink_update()` in every
`loop()`. BoatLink speaks this protocol, keeps the arm / mission rules, stores the route,
records each run on the SD card and runs the bacteria sensor through BacteriaSensor. The boat
code drives the boat, decides when to sample and tells BoatLink where it is (section 12).

## 1. Who does what

| BoatLink (library) | Boat code (navigation firmware) |
|---|---|
| Bluetooth LE, framing, parsing, answers, the shared key | GPS, compass, motors, navigation, turbidity |
| Arm / start / disarm / E-stop rules and the mode (section 7) | Drives **only** while `boatlink_may_drive()` is true; checks it every loop |
| Receives, checks and stores the route (also in flash) | Follows the route; reports the next target and the end |
| Geofence check on every position during a mission | Reports every GPS position; decides what to do when GPS is lost |
| Run log on the SD card, run download | Decides what to do when the SD card fails on a mission |
| Bacteria sensor: tests with position, Sensor-page commands, calibration (calls BacteriaSensor) | Decides **where** to sample, stops, calls `boatlink_take_sample()` |
| | Optional: its own stop switch → `boatlink_stop("switch")` |

The safety rules live in one place (BoatLink), so the app and the boat cannot disagree about
them and the boat code cannot forget one.

## 2. Transport

**Bluetooth LE** (ESP32-S3: the ESP32-S3-DevKitC bench board, the Arduino Nano ESP32). One app
connected at a time.

- Nordic UART Service: service `6E400001-B5A3-F393-E0A9-E50E24DCCA9E`;
  RX `6E400002-B5A3-F393-E0A9-E50E24DCCA9E` (app → boat, write);
  TX `6E400003-B5A3-F393-E0A9-E50E24DCCA9E` (boat → app, notify).
- The boat advertises its name (`BOATLINK_NAME`, e.g. `Sentinel`) and the service UUID. It
  stops advertising while an app is connected.
- Both directions are a **byte stream**: a line may arrive in several packets and a packet
  may hold the end of one line and the start of the next. The receiver collects bytes up to
  `\n`. Each side cuts what it sends into packets of at most MTU − 3 bytes (20 bytes at worst,
  ~240 usually). The app writes with response, so its packets arrive in order and are not lost.

There is no wired link. USB only powers the board and carries BoatLink's debug output (a
serial monitor), never protocol messages.

## 3. Lines

- One JSON object per line, ending in `\n` (a `\r` before it is ignored). Compact: no spaces
  outside strings.
- **ASCII only.** Characters outside ASCII are written as `\uXXXX` escapes. So bytes and
  characters are the same thing everywhere below.
- Every message has a string `t` (its type).
- **Line limits** (with the `\n`): **boat → app 768 bytes**, **app → boat 256 bytes**. Every
  message below fits; long data (a route, a run file) goes in chunks (sections 8 and 10).
  Lines in the run file on the SD card have no limit.
- Receivers ignore fields they do not know. The app logs and ignores a message type it does
  not know; the boat answers an unknown command with `ack` `unknown`.
- A line that cannot be used never crashes either side. The boat answers it with `error`.
- Numbers: `lat` / `lon` WGS84 decimal degrees, 6 decimals (~0.1 m); distances in metres;
  `spd` m/s, 1 decimal; `hdg` whole degrees, 0 = north, clockwise; `bat` and every `pct` whole
  percent; `ms` time in milliseconds (section 3.1); `dur` milliseconds.
- CRC: CRC-32 as in zlib / Ethernet (reflected polynomial `EDB88320`, start `FFFFFFFF`, final
  XOR `FFFFFFFF`) over the bytes, written as 8 lowercase hex digits. Check: CRC of the 9 bytes
  `123456789` is `cbf43926`.

### 3.1 Time

`ms` is milliseconds since 1970-01-01 UTC once the boat knows the time, from GPS
(`boatlink_set_gps_time`) or else from the app's `time` command (sent on every connect).
Before either, it is milliseconds since the boat started. `tel.clock` says which:
`"gps"`, `"app"` or `"boot"`. GPS time wins over app time. The app also stamps every line with
the PC's time in its session log.

## 4. Session and the shared key

A **session** starts when the app sends `hello` and ends when the link drops (or with the
next `hello`). A new session starts with: a new challenge, not signed in, an empty list of
remembered answers (section 5), no route upload and no run download in progress.

Bluetooth LE has no password by default: anyone in range with a free phone app could connect
and send `arm`. So the boat only obeys an app that knows the **shared key**:

1. The key is `SPRO3G11D`. It is built into the app and into BoatLink (`BOATLINK_KEY`); users
   never type or see it.
2. The boat's `hello` carries `nonce`, the **challenge**: 16 lowercase hex digits, random,
   new for every session.
3. The app sends `auth` with `mac` = the first 16 lowercase hex digits of
   HMAC-SHA256(key = the ASCII bytes of the key, message = the ASCII bytes of `nonce` exactly
   as received). Check: key `SPRO3G11D`, nonce `9f3a61c07be24d18` → `mac` `ac48f70fd29a0003`.
4. The boat computes the same and compares. If they match, the session is **signed in** until
   it ends. If not: `ack` `bad_key`; the app may try again in the same session.

Before signing in, the boat accepts only `hello`, `auth`, `ping`, `time`, `runs`, `run_get`,
`run_stop`, `s_get` and **`estop`**. Every other command is refused with `locked`.
**E-stop is never locked**: anyone may stop the boat.

The key never goes over the air. A listener sees one `mac`, which is good only for that
session's challenge. Limits, honestly: the key is in our source code, so it keeps out
strangers with a phone app, not someone who has read the code. A product would use Bluetooth
pairing with a passkey (an encrypted link); we do not, because pairing on Windows with `bleak`
is unreliable and a stale pairing after re-flashing could lock us out on the demo day.
`hello.key` is false when `BOATLINK_KEY` is empty (bench tests): then nothing is locked and
`auth` is not needed.

## 5. Commands (app → boat)

Every command carries `id`: an integer from 1 to 2147483647, increasing within an app
session. The boat answers **every** command with exactly one `ack`, at once, before any
other message the command causes:

```json
{"t":"ack","id":12,"cmd":"arm","ok":false,"why":"not_armed"}
```

`cmd` repeats the command's `t`; `why` is present only when `ok` is false (section 5.2).

- **Re-sending is safe.** The boat remembers the answers to the last 8 commands of the
  session. A command with the same `id` and `t` as a remembered one gets the same `ack` again
  but is **not done again**. The app re-sends `estop` every 0.5 s until its `ack` arrives.
- A command without a usable `id` gets `error` `no_id` and is not done, **except `estop`,
  which is always done**.
- Long work (a test, a calibration, a download) reports through its own messages after the
  `ack`.

### 5.1 The commands

| `t` | Fields | What the boat does |
|---|---|---|
| `hello` | | starts a new session (section 4); answers `ack`, then `hello`, `tel`, `sensor`, `cal` (and `b_cfg` when the boat has settings, section 5.4) |
| `auth` | `mac` | signs the session in (section 4). Refused: `bad_key`, `bad` |
| `ping` | | nothing (a link check) |
| `time` | `utc` (ms since 1970, UTC) | sets its clock, unless it has GPS time |
| `arm` | optional `no_fix_ok` (`true`) | → `ready`. Already armed: ok, nothing changes. Refused, checked in this order: `no_route`, `no_sd`, `busy` (the sensor is testing or calibrating), `no_fix` (no GPS fix and no `no_fix_ok`), `outside_fence` (has a fix outside the geofence) |
| `start` | | `ready` → `mission`. Already on a mission: ok, nothing changes. Refused: `not_armed`, `no_sd` |
| `disarm` | | `ready` / `mission` → `idle`, stops at once; `stopped` → `idle`. Always ok |
| `estop` | | → `stopped`, stops at once. Always ok: also when already stopped, also when not signed in |
| `route_begin` | `route` (id), `n` (pieces), `len` (bytes), `crc` | starts a route upload; replaces an unfinished one. Refused: `armed`, `too_big` (not enough memory), `bad` |
| `route_chunk` | `i` (0 … n − 1), `d` (the piece) | keeps the piece (the same `i` again replaces it). Refused: `armed`, `bad` (no upload, `i` out of range) |
| `route_end` | | checks the route (section 8); ok → it replaces the stored route. Refused: `armed`, `incomplete`, `checksum`, `bad`; the old route stays |
| `runs` | | `ack`, then the list of runs (section 10.4) |
| `run_get` | `run` (id), optional `from` (first piece, default 0) | `ack`, then the pieces and `run_end` (section 10.4); replaces a download still going out. Refused: `no_run`, `recording`, `no_sd` |
| `run_stop` | | stops a download that is going out (no `run_end`). Always ok |
| `s_led` | `led` (`off` / `blue` / `amber`), `pct` (0–100) | LED test: `bacteria_set_led` |
| `s_read` | | one `reading`: `bacteria_read_now` |
| `s_test` | | one test: `srun` per run, then `sample`: `bacteria_start_test` |
| `s_cal` | | calibration with clean water, ~30 min, progress in `sensor`, then `cal`: `bacteria_start_calibration` |
| `s_stop` | | stops a test (no result) or a calibration (the old one stays): `bacteria_stop` |
| `s_set` | `gain` (index 0–10) and / or `pct` (test LED power 10–100) | `bacteria_set_gain` / `bacteria_set_test_power`, kept until restart |
| `s_get` | | `sensor`, every `calpt` (about 10 per second), then `cal` |
| `b_set` | one or more boat settings, `name: value` (section 5.4) | sets them, then sends `b_cfg`. Refused: `bad` (no known setting in it, or a value that is not a whole number in its range: nothing is changed) |
| `m_test` | `motor` (`left` / `right` / `off`) | runs one motor for a test while disarmed (section 5.5). `off` is always ok. Refused: `armed`, `bad`, `unknown` (the boat code does not offer it) |

Sensor commands other than `s_get` are refused with `armed` while the boat is armed, `busy`
when BacteriaSensor refuses (a test or calibration runs; `s_stop` still works) and
`no_sensor` when the AS7341 does not answer.

A test the app asked for (`s_test`) and one the boat started itself send the same messages.
The boat does not record who asked; the app's session log has its own `s_test` line.

### 5.2 Refusal reasons (`ack.why`)

| `why` | Meaning |
|---|---|
| `unknown` | unknown command `t` |
| `bad` | missing or wrong field, or a route that fails a check (section 8) |
| `locked` | the session is not signed in (section 4) |
| `bad_key` | `auth` with the wrong `mac` |
| `armed` | not allowed while armed |
| `not_armed` | `start` while not armed |
| `no_route` | `arm` with no route stored |
| `no_sd` | the SD card is missing or not working |
| `no_fix` | `arm` without a GPS fix (section 5.3) |
| `outside_fence` | `arm` with a GPS fix outside the geofence |
| `too_big` | not enough memory for the route |
| `incomplete` | `route_end` with pieces missing |
| `checksum` | `route_end`: `len` or `crc` does not match |
| `no_run` | `run_get` for a run that is not on the card |
| `recording` | `run_get` for the run being recorded now |
| `busy` | the sensor is testing or calibrating |
| `no_sensor` | the AS7341 does not answer |

### 5.3 Arm without a GPS fix (indoor tests)

`arm` needs a GPS fix. Indoors there is none, so:

1. The user clicks **Arm**; the boat refuses `no_fix`. The app shows the refusal inline and,
   under the Arm button, a checkbox **"Arm without GPS fix (indoor test)"**.
2. With the box ticked, the next click sends `arm` with `"no_fix_ok":true`. The boat arms and
   sends event `armed` with `text` `"no GPS fix"`; the app shows that next to ARMED.
3. The app clears the box after arming, on disconnect and 30 s after it was ticked.

`no_fix_ok` skips only the fix. With a fix, the geofence is checked as usual; without one it
is checked as soon as a fix comes during the mission. The SD card is needed either way.

### 5.4 Boat settings (`b_set`, `b_cfg`)

Settings of the **boat code** that the app may change, e.g. the motor power or how often to
sample. The boat code declares them (`boatlink_add_setting`, section 12); BoatLink checks and
stores them and tells the app. The app draws its controls from `b_cfg`, so a new setting needs
no change in the app.

```json
{"t":"b_set","id":21,"motor_pct":40}
{"t":"b_cfg","set":{"motor_pct":40,"smp_m":10},"min":{"motor_pct":0,"smp_m":1},"max":{"motor_pct":100,"smp_m":500}}
```

- Names: 1–12 characters `a`–`z`, `0`–`9`, `_`, ending in their unit where there is one
  (`_pct` percent, `_m` metres, `_s` seconds). Values: whole numbers (32 bit). At most 8.
- `b_cfg` is sent after `hello` (after `cal`), after every accepted `b_set` and when the boat
  code adds a setting while an app is connected. A boat without settings never sends it.
- `b_set` needs the session to be signed in (section 4). It is allowed while armed: the boat
  code decides what a change means on a mission. All values are checked first; one bad value
  refuses the whole command. Fields it does not know are ignored, like everywhere else.
- Settings are kept until the boat restarts; then the boat code's defaults apply.

### 5.5 Motor test (`m_test`)

A bench check of the wiring: one motor at a time, only while **disarmed** (`idle` or
`stopped`). The boat code offers it (`boatlink_allow_motor_test`, section 12) and chooses the
power; a boat that does not offer it answers `unknown`.

```json
{"t":"m_test","id":30,"motor":"left"}
{"t":"event","ms":1765891200000,"what":"m_test","text":"left"}
```

- Needs the session to be signed in (section 4). Refused while armed (`armed`).
- `left` / `right` runs that motor (and stops the other one); the same one again restarts the
  time limit. `off`, **20 s** after the last `m_test`, any mode change (arm, `estop`, …), and
  the app disconnecting all end the test.
- Event `m_test` (section 6.2) every time the motor under test changes, with the text
  `left`, `right` or `off`: the app shows what the boat reports, not what it asked for.

## 6. Messages (boat → app)

| `t` | When | Fields |
|---|---|---|
| `hello` | after the `hello` command | `proto` (1), `fw` (e.g. `"boatlink-1.0"`), `board` (`"esp32s3_devkitc"`, `"nano_esp32"`), `boat` (name), `boot` (random 1–65535 per power-up: a new value means the boat restarted), `up` (seconds since start), `nonce`, `key` (true when a key is set) |
| `tel` | every 0.5 s while connected, and at once after every mode change | below |
| `ack` | every command | `id`, `cmd`, `ok`, `why` |
| `event` | something happened | `ms`, `what`, optional `text` |
| `error` | a line could not be used | `why` (`bad_json`, `no_type`, `no_id`, `too_long`), `text` (the first 40 characters of the line) |
| `sensor`, `reading`, `srun`, `sample`, `cal`, `calpt` | section 9 | |
| `runs`, `run_chunk`, `run_end` | section 10.4 | |
| `b_cfg` | section 5.4 | `set`, `min`, `max`: objects `name: value` |

### 6.1 `tel`

```json
{"t":"tel","ms":1796561315320,"clock":"gps","arm":"armed","mode":"mission","lat":54.909889,"lon":9.782853,"fix":true,"hdg":273,"spd":1.4,"bat":82,"route":"r12a84a1c","wp":2,"smp":4,"sd":true}
```

| Field | Meaning |
|---|---|
| `ms`, `clock` | time and where it comes from (section 3.1) |
| `arm` | `"disarmed"` / `"armed"` |
| `mode` | `"idle"` / `"ready"` / `"mission"` / `"stopped"` (section 7) |
| `lat`, `lon` | last position from the boat code; `null` before the first one |
| `fix` | the position is from a current GPS fix |
| `hdg`, `spd`, `bat` | as the boat code reports them; `null` when unknown |
| `route` | id of the stored route, or `null` |
| `wp` | next target: 0 … n − 1 a waypoint, n (the number of waypoints) the end point; `-1` when not on a mission |
| `smp` | samples taken since the last `start` |
| `sd` | the SD card works |

Why every 0.5 s: it keeps the shown position and state fresh, and the app sees within about
1.5 s that the boat went out of range. It does not delay an E-stop: the boat acts on `estop`
the moment it arrives (BoatLink sets the stop in the Bluetooth receive handler, so
`boatlink_may_drive()` is false even before the next `loop()`), and the app knows it worked
from the `ack`, usually within 0.1 s. The power cost is small next to the motors.

### 6.2 `event.what`

| `what` | When | `text` |
|---|---|---|
| `armed` | `arm` accepted | `"no GPS fix"` when armed without one |
| `disarmed` | `disarm` while armed | |
| `started` | `start` accepted | the run id |
| `estop` | `estop` while not already stopped | |
| `stopped` | the boat code stopped (`boatlink_stop`) | its reason, e.g. `"switch"`, `"no GPS"` |
| `fence` | outside the geofence on a mission: stopped | |
| `mission_done` | end point reached: disarmed | |
| `route_stored` | `route_end` accepted | the route id |
| `sd_error` | the SD card failed or was removed | what failed |
| `note` | the boat code wrote a note (`boatlink_note`) | the note |
| `m_test` | the motor test changed (section 5.5) | `left`, `right` or `off` |

## 7. Modes and rules (kept by BoatLink)

| `mode` | `arm` | May drive | Meaning |
|---|---|---|---|
| `idle` | disarmed | no | at start-up, after `disarm`, after the end point |
| `ready` | armed | no | armed, waiting for `start` |
| `mission` | armed | **yes** | following the route; carries on when the link drops |
| `stopped` | disarmed | no | after `estop`, the geofence or the boat code's own stop |

| From | Cause | To | Event |
|---|---|---|---|
| `idle`, `stopped` | `arm` accepted | `ready` | `armed` |
| `ready` | `start` accepted | `mission` (a run starts) | `started` |
| `ready`, `mission` | `disarm` | `idle` | `disarmed` |
| `stopped` | `disarm` | `idle` | |
| `ready`, `mission` | `estop` | `stopped` | `estop` |
| `idle` | `estop` | `stopped` | `estop` |
| `mission` | a position with a fix outside the geofence | `stopped` | `fence` |
| `ready`, `mission` | `boatlink_stop(why)` | `stopped` | `stopped` |
| `mission` | `boatlink_mission_done()` | `idle` | `mission_done` |

- The boat **starts up `idle`** and drives only in `mission` (`boatlink_may_drive()`).
- **No SD card, no mission:** `arm` and `start` need a working card, which holds the only
  complete record of a run.
- A route can only be replaced while disarmed.
- **Losing the link changes nothing.** A mission ends only by `disarm`, `estop`, the
  geofence, the end point or the boat code's own stop.
- **GPS lost on a mission:** the boat code decides (it stops with `boatlink_stop("no GPS")`,
  or keeps going). BoatLink does not check the geofence without a fix.
- **SD card fails on a mission:** BoatLink sends `sd_error`, `tel.sd` becomes false and the
  run file stays unfinished. The mission goes on unless the boat code decides otherwise: it may
  carry on without the card, head straight for the end point (`boatlink_set_target(n)`) or
  stop (`boatlink_stop("no SD")`). The app's live log then holds what it received.
- Sampling on a mission is the boat code's decision. Sensor commands from the app are refused
  while armed.

## 8. Routes

The **route text** is compact JSON with 6 decimals, in this order:

```
{"start":[lat,lon],"wp":[[lat,lon],...],"end":[lat,lon],"fence":[[lat,lon],...]}
```

- `start`: where the boat is launched (for the record and the map; not a target).
- `wp`: the waypoints in order; may be empty. The boat drives them, then to `end`.
- `fence`: the geofence corners in order, at least 3; the polygon closes itself (the last
  corner is not repeated).

**Upload:** the app cuts the text into pieces of at most **160 bytes** and sends
`route_begin` (route id = `"r"` + the CRC of the text; `n` pieces; `len`; `crc`), every
`route_chunk` and `route_end`, each one after the `ack` of the one before. With 160-byte
pieces a `route_chunk` line always fits in 256 bytes.

**`route_end` checks** (refusal in brackets): every piece there (`incomplete`); `len` and
`crc` match (`checksum`); the text parses, `start` and `end` are there, `fence` has at least 3
corners, and `start`, `end` and every waypoint are inside the fence (`bad`). Only then does
the new route replace the stored one. **A route is never half stored:** after any refusal,
and after a disconnect during the upload, the previous route stays.

**No fixed size limit.** BoatLink takes memory for the route when `route_begin` gives its
size and refuses `too_big` if there is not enough. A point takes 8 bytes (two 32-bit integers
in millionths of a degree), so 10 000 waypoints are 80 kB. The route is also kept in flash and
survives a restart (the boat still starts up disarmed). A final product would set real limits;
this proof of concept does not.

## 9. Bacteria sensor

The messages carry the BacteriaSensor library's own structs (`BacteriaSensor.h` section 5),
so BoatLink passes them on unchanged. Arrays of 10 are the channels F1 … F8, Clear, NIR.
`gain` is BacteriaSensor's gain index 0–10 (0.5×, 1×, 2× … 512×). `led` is `"off"`,
`"blue"` or `"amber"`.

| `t` | Taken from | Sent | Fields |
|---|---|---|---|
| `sensor` | `bacteria_status_t` | after `hello`, on every change, after every sensor command; during a calibration when `cal_pct` changes | `found`, `busy`, `testing`, `calibrating`, `cal_pct`, `cal_stored`, `cal_ok` (`calibration_covers`), `led`, `led_pct`, `gain`, `pct` (`test_power_pct`), `fs` (`full_scale`) |
| `reading` | `bacteria_reading_t` | every new reading; at most 4 per second (extra ones are skipped); **live only, not on the SD card** | `ms`, `src` (`single` / `test` / `calibration`), `phase` (`dark1` / `blue` / `dark2` / `amber`, `""` for a single reading), `led`, `led_pct`, `gain`, `fs`, `sat` (10 × 0 / 1), `ch` (10 counts) |
| `srun` | `bacteria_run_t` | each run of a test (1, or up to 9 with the confirmation) | `ms`, `run`, `runs` (`runs_planned`), `pass`, `gain`, `pb`, `pa` (blue / amber LED power), `sat` (bool), `says`, `reason`, `cal` (`calibrated`), `cyano`, `cyano_min`, `algae`, `algae_min`, `pc`, `back_b`, `back_a`, `move_b`, `move_a`, `dark1`, `blue`, `dark2`, `amber` (10 counts each) |
| `sample` | `bacteria_result_t` + position | the final answer of every test | `ms`, `n` (sample number since start-up), `lat`, `lon`, `fix` (position at the end of the test), `says`, `text`, `reason`, `cyano`, `cyano_min`, `algae`, `back`, `runs`, `runs_cyano`, `dur` |
| `cal` | `bacteria_cal_summary_t` | after `hello`, when a calibration ends, on `s_get` | `stored`, `ok` (only when a calibration just ended: it passed and was saved), `usable_b`, `usable_a` (of 110), `blue`, `amber` (11 strings of 10 letters: one per gain, one letter per power 10 … 100 %) |
| `calpt` | `bacteria_get_calibration_point` | on `s_get`: every point of both LEDs | `led`, `gain`, `pct`, `status`, `min` (`threshold_pct`), `blank` (10), `noise` (10) |

Signals (`cyano`, `algae`, `pc`) are BacteriaSensor's `*_signal_pct`, `cyano_min` /
`algae_min` its `*_threshold_pct`, `back*` its `light_back_*_pct`, `move_*` its
`moving_*_pct`. `ms` is converted from the board's `millis()` to protocol time (section 3.1).
`text` is at most 40 characters.

`says`:

| `says` | BacteriaSensor |
|---|---|
| `cyano` | `BACTERIA_CYANO_FOUND` |
| `algae` | `BACTERIA_NO_CYANO` with `other_algae` (`sample` only) |
| `clear` | `BACTERIA_NO_CYANO` |
| `uncertain` | `BACTERIA_UNCERTAIN`; `reason` says why |
| `none` | `BACTERIA_NO_RESULT` (`srun` only) |

The app shows these and never judges them. Its heat map uses `cyano / cyano_min` and is
labelled a visualisation.

## 10. Runs on the SD card

### 10.1 The SD card module

A 3.3 V SPI module with the pins `3V3`, `CS`, `MOSI`, `CLK`, `MISO`, `GND`. The ESP32-S3's
pins are 3.3 V too, so it connects directly. Any free pins work: they are set in `BoatLink.h`
(`BOATLINK_SD_CS`, `_MOSI`, `_SCK`, `_MISO`) or in `platformio.ini`.

| Module | ESP32-S3-DevKitC (bench) | Nano ESP32 | Note |
|---|---|---|---|
| 3V3 | 3V3 | 3V3 | the card draws short ~100 mA peaks while writing: a 10 µF capacitor across 3V3–GND at the module helps |
| GND | GND | GND | |
| CS | GPIO39 | D10 | `BOATLINK_SD_CS` |
| MOSI | GPIO40 | D11 (COPI) | |
| CLK | GPIO41 | D13 (SCK) | on the Nano, D13 also drives the on-board LED, which flickers while the card works: harmless |
| MISO | GPIO42 | D12 (CIPO) | |

The rest of the bench board's wiring, so nothing shares a pin: AS7341 SDA GPIO8 / SCL GPIO9,
sensor LEDs blue GPIO4 / amber GPIO5 (LED supply from the 5V pin, which gives USB's 5 V once
the board's IN-OUT pad is bridged), test buttons GPIO6 / 7 / 15. GPIO35–37 are taken by the
board's octal PSRAM. On the Nano: AS7341 on A4 / A5, LEDs D5 / D6. Card: FAT32, at most 32 GB.

**Library: the `SD` library of the ESP32 Arduino core** (`#include <SD.h>`).

- Nothing to install, and it comes with the board support, so the versions always match.
- It sits on the ESP-IDF FAT file system, which is well tested and keeps what was flushed
  when the power is cut with a file open.
- Fast enough with a lot to spare: a run writes a few hundred bytes per second, and reading
  for a download is far faster than Bluetooth.
- Not chosen: **SdFat** (faster, exFAT for cards over 32 GB, but an extra dependency whose API
  changed between versions; we need neither) and **SD_MMC** (needs 4-bit SD wiring, not SPI).

BoatLink tries the card at start-up and again every 5 s while not on a mission, so a card put
in later is found. `tel.sd` shows whether it works.

### 10.2 The run file

A **run** is everything from `start` until the mission ends. BoatLink writes it to
`/runs/<id>.jsonl`, one message per line, flushed every second. The run id is `r` + the UTC
start time as `YYMMDD_hhmmss` (e.g. `r261206_142310`) when the clock is `gps` or `app`, else
`b` + a 4-digit counter kept in flash (`b0001`, …).

| Line | Fields |
|---|---|
| `run` (first) | `id`, `ms`, `clock`, `route` (id), `start`, `end`, `n_wp`, `n_fence`, `fw`, `boot` |
| `run_wp` | `i` (index of the first), `wp` (up to 20 waypoints), as many lines as needed |
| `run_fence` | `i`, `fence` (up to 20 corners), as many lines as needed |
| `tel` | as live, every 0.5 s, also out of range |
| `event`, `srun`, `sample` | as live |
| `run_close` (last) | `ms`, `why` (the `what` of the event that ended the run), `lines` (lines before this one) |

A run file is **complete** when its last line is `run_close` and `lines` matches.

### 10.3 The index

After closing a run, BoatLink adds a line to `/runs/index.jsonl`:
`{"id":…,"ms":…,"end_ms":…,"lines":…,"len":…,"crc":…,"done":true}` (`len` and `crc` of the
whole file). At start-up it looks for run files without an index line (left open by a power
cut or a card error) and adds them with `"done":false` and the `len` and `crc` they have. So
listing runs never reads whole files, and an unfinished run can still be downloaded.

### 10.4 Download

| Direction | `t` | Fields |
|---|---|---|
| boat → app | `runs` | `part` (0 …), `parts`, `runs`: up to 4 index entries per message; the newest 12 runs, newest first, in at most 3 messages. No runs: one message with `"parts":1,"runs":[]` |
| boat → app | `run_chunk` | `run`, `i`, `n`, `d`: bytes `i × 300` … `i × 300 + 299` of the file, as a JSON string |
| boat → app | `run_end` | `run`, `n` (number of pieces), `len`, `crc` (of the whole file) |

- `run_get` sends pieces `from` … n − 1, then `run_end` (only `run_end` when `from` ≥ n).
  `n` = `len` / 300, rounded up.
- The file is ASCII, so a piece is always a valid string. Escaped, it is at most 600 bytes,
  so a `run_chunk` line always fits in 768 bytes.
- BoatLink sends pieces as fast as Bluetooth takes them, between telemetry and answers, and
  stops when the link drops.
- The app marks a download complete only when it has every piece and `len` and `crc` match;
  otherwise it asks again with `from` = the first missing piece. A complete download of a
  `done:false` file is a complete copy of an unfinished run; the app shows it as such.
- At 0.5 s telemetry a 30-minute run is roughly 500 kB: about half a minute to a minute to
  download (to be measured).

## 11. Example

```
app  → {"t":"hello","id":1}
boat ← {"t":"ack","id":1,"cmd":"hello","ok":true}
boat ← {"t":"hello","proto":1,"fw":"boatlink-1.0","board":"nano_esp32","boat":"Sentinel","boot":40961,"up":312,"nonce":"9f3a61c07be24d18","key":true}
boat ← {"t":"tel","ms":312004,"clock":"boot","arm":"disarmed","mode":"idle","lat":null,"lon":null,"fix":false,"hdg":null,"spd":null,"bat":91,"route":null,"wp":-1,"smp":0,"sd":true}
boat ← {"t":"sensor",...}
boat ← {"t":"cal",...}
app  → {"t":"arm","id":2}
boat ← {"t":"ack","id":2,"cmd":"arm","ok":false,"why":"locked"}
app  → {"t":"auth","id":3,"mac":"ac48f70fd29a0003"}
boat ← {"t":"ack","id":3,"cmd":"auth","ok":true}
app  → {"t":"time","id":4,"utc":1796561315320}
boat ← {"t":"ack","id":4,"cmd":"time","ok":true}
app  → {"t":"route_begin","id":5,"route":"r12a84a1c","n":2,"len":200,"crc":"12a84a1c"}
boat ← {"t":"ack","id":5,"cmd":"route_begin","ok":true}
app  → {"t":"route_chunk","id":6,"i":0,"d":"{\"start\":[54.909889,9.782853],\"wp\":[[54.910302,9.781900],[54.910750,9.783120]],\"end\":[54.909950,9.783400],\"fence\":[[54.909500,9.781200],[54.911200,9.781200],[54"}
boat ← {"t":"ack","id":6,"cmd":"route_chunk","ok":true}
app  → {"t":"route_chunk","id":7,"i":1,"d":".911200,9.784100],[54.909500,9.784100]]}"}
boat ← {"t":"ack","id":7,"cmd":"route_chunk","ok":true}
app  → {"t":"route_end","id":8}
boat ← {"t":"ack","id":8,"cmd":"route_end","ok":true}
boat ← {"t":"event","ms":1796561316101,"what":"route_stored","text":"r12a84a1c"}
app  → {"t":"arm","id":9}
boat ← {"t":"ack","id":9,"cmd":"arm","ok":false,"why":"no_fix"}
app  → {"t":"arm","id":10,"no_fix_ok":true}            (the user ticked "Arm without GPS fix")
boat ← {"t":"ack","id":10,"cmd":"arm","ok":true}
boat ← {"t":"event","ms":1796561317002,"what":"armed","text":"no GPS fix"}
boat ← {"t":"tel",...,"arm":"armed","mode":"ready",...}
app  → {"t":"estop","id":11}
boat ← {"t":"ack","id":11,"cmd":"estop","ok":true}
boat ← {"t":"event","ms":1796561320450,"what":"estop"}
```

The route text in this example is 200 bytes with CRC `12a84a1c`: a test case for both sides.

## 12. BoatLink for the boat code (sketch)

The library's header is the final word on names; this is the shape.

```c
#include "BacteriaSensor.h"
#include "BoatLink.h"    // settings at the top: BOATLINK_NAME, BOATLINK_KEY, the SD card pins

void setup() {
    boatlink_begin();                        // also starts BacteriaSensor and the SD card
}

void loop() {
    boatlink_update();                       // EVERY loop: link, rules, run log, sensor (calls bacteria_update)

    if (gps_has_new_fix()) {
        boatlink_set_position(lat, lon, true);    // on a mission also checks the geofence
        boatlink_set_gps_time(gps_utc_ms);
    }
    boatlink_set_motion(heading_deg, speed_mps);
    boatlink_set_battery(battery_pct);

    if (!boatlink_may_drive()) {             // not on a mission (or E-stop, geofence, ...)
        motors_off();
        return;
    }
    if (!boatlink_sd_ok()) {                 // the card failed: our choice, e.g. go to the end
        // boatlink_set_target(boatlink_route()->n_wp);   or   boatlink_stop("no SD");
    }

    if (sampling) {                          // stand still while the sensor measures
        bacteria_result_t r;
        if (boatlink_sample_done(&r)) sampling = false;   // already sent and logged with the position
        return;
    }
    if (want_a_sample_here()) {              // the boat's own decision (e.g. its turbidity sensor)
        motors_off();
        sampling = boatlink_take_sample();   // false if the sensor is missing or busy
        return;
    }

    const boatlink_route_t *route = boatlink_route();   // start, wp[], n_wp, end, fence[], n_fence
    int target = boatlink_target();                     // 0 .. n_wp - 1 a waypoint, n_wp the end point
    drive_towards(target == route->n_wp ? route->end : route->wp[target]);
    if (reached(target)) {
        if (target == route->n_wp) boatlink_mission_done();   // disarms, closes the run
        else boatlink_set_target(target + 1);
    }
}
```

Also: `boatlink_mode()`, `boatlink_connected()`, `boatlink_stop("why")` (the boat's own stop:
switch, GPS lost, …), `boatlink_note("text")` (an event in the run log and the app),
`boatlink_add_setting("motor_pct", 0, 100, 50)` in `setup()` and `boatlink_setting("motor_pct")`
in `loop()` (boat settings the app may change, section 5.4), `boatlink_allow_motor_test()` in
`setup()` and `boatlink_motor_test()` in `loop()` (0 none, 1 left, 2 right: section 5.5). Rules
for the boat code: keep `loop()` fast (well under 50 ms; no blocking BacteriaSensor calls on a
mission), and turn the motors off the moment `boatlink_may_drive()` is false.
