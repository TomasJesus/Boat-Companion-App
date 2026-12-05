# Protocol: boat companion app ↔ boat

> # ⚠ TEMPORARY PROTOCOL: FOR TESTING WITH THE SIMULATOR ONLY ⚠
>
> **`proto` = `"temp-1"`.** This is NOT the agreed app ↔ boat protocol. It exists only so the
> app can be built and tested against the simulated boat (`--sim`) before the real protocol
> is decided (docs/PLAN.md, milestone M9). Do not implement it in boat firmware. When the real
> protocol is agreed it **replaces this file**; nothing here is kept by default.
>
> All names below live in `backend/protocol.py` (and later one TypeScript module).

## 1. Framing

- Newline-terminated JSON objects (UTF-8), one message per line, compact (no spaces).
- Every message has a string type field `t`.
- A line is at most **1536 bytes** including the newline (same as the sensor bench protocol).
  The real protocol must handle BLE packet sizes (PLAN.md section 9); this one ignores them,
  except that long data (a route) already goes in chunks.
- Bad JSON, a message without `t`, or a too-long line is logged and dropped; it never crashes
  either side. The boat answers a bad line with `error`.
- Units: `lat` / `lon` WGS84 decimal degrees, metres, seconds, percent, degrees for headings;
  `ms` is UTC time in milliseconds since 1970.

## 2. Boat → app

| `t` | When | Fields |
|---|---|---|
| `hello` | on connect, and on request | `proto`, `fw` (firmware version), `board`, `boat` (name) |
| `tel` | ~1 per second while connected | see below |
| `ack` | answer to every command | `id`, `cmd`, `ok`; `why` when `ok` is false |
| `event` | something happened | `ms`, `what`, optional `text` |
| `error` | a line from the app could not be used | `why`, optional `text` |

`tel` fields: `ms`, `arm` (`"disarmed"` / `"armed"`), `mode` (see section 4), `lat`, `lon`,
`fix` (GPS fix, bool), `hdg` (degrees, 0 = north), `spd` (m/s), `bat` (%), `route` (id of the
stored route or `null`), `wp` (index of the next target in waypoints + [end], so
`wp` = number of waypoints means "heading to the end point"; `-1` when not on a mission).

Sensor messages: section 5.

`event` `what` values: `armed`, `disarmed`, `started`, `estop`, `mission_done`
(reached the end point and disarmed itself), `fence` (geofence breach; what the boat does is
its own decision), `route_stored`.

`ack` `why` values: `unknown` (unknown command), `bad` (missing / wrong fields), `armed`
(not allowed while armed), `not_armed`, `no_route`, `on_mission`, `incomplete` (route chunks
missing), `checksum`, `busy`, `no_sensor`.

`error` `why` values: `bad_json`, `no_type`, `too_long`.

## 3. App → boat (commands)

Every command carries `id`: a positive integer, increasing within one app session. The boat
answers each with `ack` (same `id`). A command re-sent with the same `id` is the same command:
the boat answers again but does not do it twice.

| `t` | Fields | Boat does / answers |
|---|---|---|
| `hello` | `id` | sends `hello`, then `ack` |
| `ping` | `id` | `ack` ok |
| `arm` | `id` | arms if a route is stored; refused `no_route`. Already armed: ok, nothing happens |
| `start` | `id` | starts the mission; refused `not_armed` (also when no route). Already on a mission: ok |
| `disarm` | `id` | always accepted; stops the motors if moving |
| `estop` | `id` | always accepted, idempotent; stops, disarms, mode `stopped` |
| `route_begin` | `id`, `route` (id), `n` (chunk count), `len` (bytes), `crc` (CRC-32, 8 hex digits) | starts a route upload; refused `armed` |
| `route_chunk` | `id`, `i` (0 … n−1), `d` (piece of the route text) | stores the piece |
| `route_end` | `id` | checks every chunk + `len` + `crc`: ok → the new route replaces the old one; else `incomplete` / `checksum`, and the old route stays |

Route text (before chunking): compact JSON
`{"start":[lat,lon],"wp":[[lat,lon],...],"end":[lat,lon],"fence":[[lat,lon],...]}`,
6 decimals. Pieces of at most 200 characters. A route is never half stored: until
`route_end` passes, the boat keeps its previous route. Limits: at most 100 waypoints, 30
geofence corners, 64 chunks; `route` id at most 16 characters (the app uses `r` + the CRC).
The boat also refuses (`bad`) a route with a point outside its own geofence.

Sensor commands are in section 5, run download in section 6.

A command's answer comes first: the `ack`, then any messages the command caused (e.g. `hello`
after the `hello` command, `sensor` after `s_led`).

## 4. Boat states (`mode`)

| `mode` | `arm` | Meaning |
|---|---|---|
| `idle` | disarmed | at boot, after `disarm`, after `mission_done` |
| `ready` | armed | armed, waiting for `start` |
| `mission` | armed | driving the route; keeps going when the link drops |
| `stopped` | disarmed | after `estop` (or the boat's own stop, e.g. geofence) |

The boat boots `idle` / disarmed and never moves while disarmed. `arm` from `stopped` is
allowed (the user has seen the stop) and goes to `ready`.

## 5. Sensor (Sensor page, M6)

The bacteria sensor's messages reuse the shapes of the **sensor bench protocol, version 6**
(sensor repo `docs/PROTOCOL.md`), so the bench and the boat speak alike. Differences: `ms` is
UTC (as everywhere here, the bench sends uptime); `detect` also carries where the boat was;
the bench's `state` is called `sensor` here (the boat's own state is in `tel`); there is no
stream / LED cycle / auto mode; commands are JSON with an `id` and get an `ack`.

### 5.1 Boat → app

| `t` | When | Fields (bench section) |
|---|---|---|
| `sensor` | after `hello`, on every change, after every accepted sensor command | `led`, `duty` {`blue`, `amber`}, `busy`, `calibrating`, `cal`, `cal_match`, `gain`, `atime`, `astep`, `fs`, `sensor_ok` (2.4) |
| `reading` | each phase of a test, and on `s_read` | `seq`, `ms`, `src` (`single` / `test`), `phase`, `led`, `duty`, `gain`, `fs`, `sat` [10], `ch` [10] (2.5) |
| `test` | after every test sequence | as bench 2.6: `seq`, `ms`, `kind` (`sample` / `cal`), `run`, `runs`, `pass` or `step`, `steps`, `pct`, `gain`, `fs`, `duty`, `n`, `sat`, `dark1`, `blue`, `dark2`, `amber`, `diff_blue`, `diff_amber` (+ optional bench fields) |
| `detect` | after every `test` of kind `sample` | `ms`, `test_seq`, `state` (`clear` / `algae` / `cyano` / `confirm` / `uncertain`), `label`, `why` {…}, `votes` {…}, **`lat`, `lon`** (where the boat was) (2.7) |
| `calpt` | each calibrated point; all of them on `s_get` | `led`, `gain`, `duty`, `status`, `min_pct`, `blank` [10], `sd` [10] (2.8) |
| `cal` | after a calibration (`src` `run`), after `hello` and on `s_get` (`stored`) | `src`, `ok`, `reason`, `label`, `saved`, `runs`, `fs`, `gains`, `duties`, `usable`, `blue`, `amber` (2.9) |

Channel order in every array: F1 … F8, CLEAR, NIR (bench 2.2). The boat decides everything
(saturation, detection, the confirmation sweep); the app only shows it. On a mission the boat
takes samples **on its own** (the simulator: every 30 s); they arrive the same way.

### 5.2 App → boat

| `t` | Fields | Boat does |
|---|---|---|
| `s_led` | `led` (`off` / `blue` / `amber`) | LED check |
| `s_read` | | one `reading` (`src` `single`) with the current LED |
| `s_test` | | one test: 4 `reading`s, `test`, `detect`; the boat may add a confirmation sweep |
| `s_cal` | | calibration with clean water over the gain × duty grid: `test` (`kind` `cal`, with `pct`) and `calpt`s per step, then `cal` |
| `s_abort` | | stops a running test / calibration (no result is sent) |
| `s_set` | any of `gain` (`0.5x` … `512x`), `duty_blue`, `duty_amber` (0–100) | changes the settings |
| `s_get` | | sends `sensor`, every `calpt`, then `cal` (`stored`) |

Refusals (`ack` `why`): `on_mission` (every sensor command but `s_get` while on a mission),
`busy` (a test or calibration runs; `s_abort` and `s_get` still work), `armed` (`s_test` and
`s_cal` while armed: the boat may be started), `no_sensor`, `bad`. Which commands are refused
when is the boat's decision; these are the simulator's.

## 6. Runs (Runs page, M7)

### 6.1 The run file (the boat's SD card)

The boat records every mission from `start` until it stops (`mission_done`, `estop`, `fence`,
`disarmed`), also out of range: the SD card is the complete record. One file per run, JSON
Lines, the same message shapes as the live link plus three records of its own:

| `t` | Where | Fields |
|---|---|---|
| `run` | first line | `id` (at most 16 characters), `ms` (start), `route` (id), `start`, `end`, `fence` |
| `run_wp` | after `run` | `i` (index of the first), `wp` (up to 30 waypoints per line) |
| `run_close` | last line | `ms`, `why` (the stop event), `lines` (lines before this one) |

In between: `tel` (the boat's own position record, about once a second; `spd` is the boat's
speed), every `event`, and all sensor messages (section 5). A file is complete when its
`run_close` is there and `lines` matches; an SD import is checked that way.

### 6.2 Download

| Direction | `t` | Fields |
|---|---|---|
| app → boat | `runs` | `id`: the boat answers `ack`, then `runs` |
| boat → app | `runs` | `runs`: the newest 10, newest first: `id`, `ms`, `end_ms`, `lines`, `len` (bytes), `crc`, `done` |
| app → boat | `run_get` | `id`, `run`, optional `from` (first chunk, default 0): `ack`, then the chunks |
| boat → app | `run_chunk` | `run`, `i`, `n` (chunk count), `d` (up to 200 characters of the file) |
| boat → app | `run_end` | `run`, `n`, `len`, `crc` (CRC-32 of the whole file, as for routes) |

Refusals: `no_run` (unknown id), `on_mission` (the run is still being recorded), `bad`. A
new `run_get` replaces one still going out; the boat stops sending when the link drops. The
app marks a run complete only when every chunk arrived and `len` and `crc` match; otherwise
it keeps the chunks and resumes with `from` = the first missing chunk. The simulator sends
about 100 chunks per second.

## 7. Example

```
app → {"t":"hello","id":1}
boat ← {"t":"ack","id":1,"cmd":"hello","ok":true}
boat ← {"t":"hello","proto":"temp-1","fw":"sim-2","board":"sim","boat":"sim-boat"}
boat ← {"t":"tel","ms":1764870000000,"arm":"disarmed","mode":"idle","lat":54.9,"lon":9.78,"fix":true,"hdg":0,"spd":0,"bat":97,"route":null,"wp":-1}
app → {"t":"arm","id":2}
boat ← {"t":"ack","id":2,"cmd":"arm","ok":false,"why":"no_route"}
```
