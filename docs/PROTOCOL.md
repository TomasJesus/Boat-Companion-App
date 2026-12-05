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

`event` `what` values: `armed`, `disarmed`, `started`, `estop`, `mission_done`
(reached the end point and disarmed itself), `fence` (geofence breach; what the boat does is
its own decision), `route_stored`.

`ack` `why` values: `unknown` (unknown command), `bad` (missing / wrong fields), `armed`
(not allowed while armed), `not_armed`, `no_route`, `on_mission`, `incomplete` (route chunks
missing), `checksum`, `busy`.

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

Sensor commands and messages (Sensor page, M6) reuse the bench protocol shapes (`reading`,
`test`, `detect`, `cal`, `calpt`, sensor state); run download (M7) reuses the chunking above.
They are added here when those milestones start.

## 4. Boat states (`mode`)

| `mode` | `arm` | Meaning |
|---|---|---|
| `idle` | disarmed | at boot, after `disarm`, after `mission_done` |
| `ready` | armed | armed, waiting for `start` |
| `mission` | armed | driving the route; keeps going when the link drops |
| `stopped` | disarmed | after `estop` (or the boat's own stop, e.g. geofence) |

The boat boots `idle` / disarmed and never moves while disarmed. `arm` from `stopped` is
allowed (the user has seen the stop) and goes to `ready`.

## 5. Example

```
app → {"t":"hello","id":1}
boat ← {"t":"hello","proto":"temp-1","fw":"sim-1","board":"sim","boat":"sim-boat"}
boat ← {"t":"ack","id":1,"cmd":"hello","ok":true}
boat ← {"t":"tel","ms":1764870000000,"arm":"disarmed","mode":"idle","lat":54.9,"lon":9.78,"fix":true,"hdg":0,"spd":0,"bat":97,"route":null,"wp":-1}
app → {"t":"arm","id":2}
boat ← {"t":"ack","id":2,"cmd":"arm","ok":false,"why":"no_route"}
```
