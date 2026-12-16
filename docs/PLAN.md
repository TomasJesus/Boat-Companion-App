# Plan: boat companion app

> **Status: working plan, 4 December 2026.** Written while the code is being started. Anything
> here (structure, names, milestones) should change when real work shows a better way. When a
> decision is made or changes, update this file so it stays the current picture, not a history.
> Background on the wider boat project is in `docs/PROJECT.md`; the app ↔ boat contract is
> `docs/PROTOCOL.md` (protocol v1, agreed 6 Dec 2026; spoken by the app, the simulator and BoatLink).

## 1. Goal and scope

A desktop app (web UI + local Python backend) for the autonomous water-sampling boat: plan a
route, upload it, arm / start / E-stop, watch live telemetry in range, calibrate and diagnose
the bacteria sensor, review a run afterwards. A proof of concept for the student project, not
a product.

**First phase: the interface, against the simulator only.** No hardware. The microcontroller
only comes in when data has to go to / from a real board (milestone M10+).

## 2. Architecture

See the diagram in `CLAUDE.md`. Browser ↔ FastAPI backend on localhost (HTTP + one
WebSocket) ↔ boat through `backend/boat_link/`, which has two implementations behind one
interface:

| Implementation | Talks to | Used for |
|---|---|---|
| `sim` | `backend/sim/` (simulated boat, in-process) | development, tests, demos. Built first |
| `ble` | the boat over Bluetooth LE (bleak) | the real thing: ESP32-S3 dev board (M10 / M11) |

The rest of the backend and the frontend never know which one is in use.

### 2.1 Backend modules (M1)

```
backend/
  protocol.py          message names, size limit, encode / decode (docs/PROTOCOL.md)
  app/
    __main__.py        command line: --sim | --ble (--ble-name, --ble-address), --data-dir,
                       --port; starts uvicorn on 127.0.0.1
    paths.py           the data folder and its subfolders
    launch.py          desktop start (--open): frontend in the bundle, port reuse, opens
                       the browser once the backend answers (M8)
    session_log.py     the session log file
    hub.py             joins the boat link and the browser(s): logs every line, forwards
                       boat messages to the WebSocket, sends commands (sensor commands
                       with their checked fields), reconnects the link, keeps the latest
                       sensor messages for a page that (re)connects, notes and labels
    routes_store.py    saved routes: GeoJSON files in the routes folder (M4)
    geocode.py         place search for the map: forwards to OSM Nominatim (1 request / s,
                       identifying User-Agent, cached; needs internet)
    run_data.py        reads a run file (JSON Lines): route, track, samples, events, close
                       record, stats for display; a damaged line is counted and skipped (M7)
    runs_store.py      stored runs: runs\<id>\ with run.jsonl, meta.json, partial.json
                       (an unfinished download), SD import, list, load (M7)
    run_export.py      exports of a run: GeoJSON, GPX, telemetry CSV, samples CSV (M7)
    server.py          FastAPI app: /api/status, /ws, route upload, saved routes
                       (GET /api/routes, GET / PUT /api/routes/{name}), GET /api/geocode,
                       runs (GET /api/runs, GET /api/runs/{id}, POST /api/runs/{id}/download,
                       POST /api/runs/import?name=, GET /api/runs/{id}/export/{kind},
                       POST /api/runs/{id}/open), the built frontend
  boat_link/
    base.py            BoatLink: connect / disconnect / send + events (message, connected,
                       disconnected, error); shared line decoding
    sim.py             SimLink: passes encoded lines to and from sim.SimBoat (as on a wire)
    ble.py             BleLink: the real boat over Bluetooth LE (bleak, Nordic UART Service):
                       scan by name / address, notifications -> lines, writes of MTU-3 bytes
  sim/
    boat.py            SimBoat: the simulated boat (states, rules, route, driving, geofence)
    sensor.py          SimSensor: the bacteria sensor with canned data in the bench
                       protocol's shapes (tests, confirmation sweep, calibration grid)
    runs.py            SimRun: the simulated SD card's run files (M7)
    geo.py             flat-earth geometry for the simulator (distance, bearing, inside)
  tests/
```

The browser ↔ backend WebSocket messages are **not** the boat protocol. They wrap it: the
backend forwards each boat message with its raw line and a PC timestamp, plus link state
events; the browser sends commands, and the backend adds the command id before sending. The
envelope list is at the top of `backend/app/hub.py`. Route upload is a REST call
(`POST /api/route/upload`) that returns the final result; its progress also goes out over the
WebSocket. After a successful upload the backend keeps that route and sends it to the browsers
(`boat_route` envelope, also in `/api/status`), so the Live view can draw the route that is
really on the boat and the Plan view can tell whether the plan on screen is that route (its
id is also in the boat's telemetry). It is forgotten when the backend restarts: the app then
asks for a new upload before Arm.

### 2.2 E-stop in the backend (M2)

The backend, not the page, owns the E-stop, so it keeps going if the page is closed or
reloaded. One press: a new command id, sent every 0.5 s (same id) until the boat acknowledges
it. States pushed to every browser: `sending` → `confirmed`; `unreachable` while the link is
down (the press is kept and goes out the moment the link is back). Pressing again while
unconfirmed sends it again at once. A confirmed E-stop shows "E-STOP CONFIRMED" for 5 s, then
"STOPPED" (still the E-STOP button) until the boat reports it is armed again. E-stop is never refused by the backend, not even with the link down.

### 2.3 Simulator controls (for testing)

- `--sim-fast N`: simulated time runs N× faster (a 300 m route takes 10 s at `--sim-fast 20`).
  Also changed live: `POST /api/sim/speed {"time_factor": N}` (1–100), the "Simulator speed"
  buttons in the Live view (×1 … ×50). Telemetry `spd` is then the speed in real time
  (cruise 1.5 m/s × N), so it matches what the map shows.
- `--sim-dropouts`: the boat goes out of range by itself now and then (45–120 s in range,
  5–15 s out).
- `POST /api/sim/range {"in_range": false}`: take the boat out of range (and back) by hand.
- When a route is stored, the simulated boat is put at its start point (as if carried there).
- On a geofence breach the simulated boat stops and disarms (a guess: the real boat decides).
- Sensor (M6): boots with a stored calibration; a test takes 2 s (4 phases), a confirmation
  sweep 8 more runs, a calibration about 2 min at ×1 (1 s per grid step). Bench tests get a
  random canned sample (clean / algae / bloom / borderline); on a mission the boat samples
  every 30 s and the answer comes from canned bloom patches (~100 m) at its position. Its
  refusal rules (on a mission, busy, test / calibration while armed) are a guess at the boat's.
- Runs (M7): every mission is recorded on the simulated SD card (the newest 20 are kept), also
  out of range; a run download sends about 100 chunks per second and stops when the link
  drops. `GET /api/sim/sd/{id}` saves a run's SD card file, to try the SD import.

### 2.4 Frontend modules (M3, M4)

```
frontend/src/
  main.ts              shell: top bar, pages by URL hash (#mission …), status bar, 0.5 s tick
  styles.css           the look (PLAN.md 4.9): tokens, bevels, panels, buttons, E-STOP
  api/                 protocol.ts (protocol v1 names), envelopes.ts (browser <->
                       backend messages), connection.ts (the only module that talks to the
                       backend: WebSocket with auto-reconnect, commands + answers, REST),
                       runs.ts (stored run types)
  state/               store.ts (app state from envelopes, pure reducer), stale.ts (3 s),
                       rules.ts (when Upload / Arm / Start / Disarm / sensor commands are
                       possible, view switch, E-STOP label, mission outcome): pure functions
                       with tests; sensor.ts (the sensor as the boat reports it)
  route/               the route editor's logic: model.ts (plan, edits, point references),
                       geo.ts, checks.ts, fence.ts (auto geofence), coverage.ts (cover an
                       area), coords.ts (typed coordinates), files.ts (GeoJSON / GPX)
  ui/                  dom.ts (tiny element builder, no framework), help.ts ("?" tips),
                       tile.ts (instrument tile), says.ts (the boat's answer as a badge),
                       panes.ts (resizable side columns of Telemetry / Sensor / Runs),
                       menu.ts (right-click menu), splitter.ts (resizable panes),
                       topbar.ts (tabs, boat chips, E-STOP), statusbar.ts, format.ts
  pages/               page.ts (interface), placeholder.ts (unused for now),
                       runs/ (stored runs, the boat's list with download / resume, SD
                       import, run map with sample dots, heat map (heatmap.ts),
                       completeness, exports),
                       telemetry/ (boat state tiles, out-of-range banner, link, notes and
                       sample label, session log view with filters),
                       sensor/ (commands, channel chart, current test's runs, recent
                       samples, the boat's answer, calibration grid),
                       mission/ (index (layout, keys), editor (plan, undo / redo, tool,
                       selection, browser copy), mapview (Leaflet), search, planpanel,
                       wptable, livepanel, startdialog)
```

No UI framework: the views are small classes that build their elements once and update them
from the store. The plan being edited is kept in the browser (localStorage) so a reload loses
nothing; Save writes it to the routes folder. Fonts (Chakra Petch, Share Tech Mono) come from
npm (`@fontsource`) and are bundled, so they also work without internet.

## 3. Technology choices

| Part | Choice | Status |
|---|---|---|
| Backend | Python 3.11+ (dev PC: 3.13), FastAPI, uvicorn | decided |
| Bluetooth LE | bleak | decided |
| Frontend | TypeScript, built with Vite | decided |
| Map | Leaflet 1.9 + online OSM tiles | decided |
| Frontend tests | Vitest (+ jsdom for DOM tests) | decided, see 3.1 |
| Backend tests | pytest (+ pytest-asyncio, httpx2 for FastAPI's TestClient) | decided |
| Data folder | `Documents\BoatCompanion\` | decided, see 3.2 |
| Run data format | JSON Lines | decided, see 4.5 |
| Packaging | PyInstaller | decided |
| Firmware | PlatformIO, Arduino framework (`firmware/`) | decided |
| Test board | ESP32-S3-DevKitC clone, N16R8 module (Bluetooth LE). The wired D1 mini link was dropped (4.7) | decided |
| Final board | Arduino Nano ESP32 (ESP32-S3), Bluetooth LE | decided |

### 3.1 Why Vitest

- It **is** the Vite pipeline: tests compile TypeScript exactly like the app does, with the
  same config. Jest needs a second TypeScript setup (ts-jest or Babel) and its ES-module
  support is still awkward.
- Same `describe` / `it` / `expect` API as Jest, so examples and students' experience carry over.
- jsdom gives a fake DOM for the few UI pieces worth unit-testing (the E-STOP button's
  re-send / confirmed states, stale-data marking, the route checklist) without a browser.
- What it does not do: run a real browser. Most frontend logic worth testing is plain
  TypeScript (message handling, route checks, geofence proposal, timers). The real-browser
  check is manual, Firefox first. Playwright (which drives Firefox) can be added later for a
  few end-to-end smoke tests if that gets tedious.

### 3.2 Where the data lives

`Documents\BoatCompanion\` (found with `platformdirs.user_documents_dir()`, which follows a
OneDrive-redirected Documents folder), with `--data-dir <path>` to override it:

```
Documents\BoatCompanion\
  routes\<name>.geojson
  runs\<run id>\        run data (JSON Lines), metadata, exports
  logs\log_YYMMDD_hhmmss.txt
```

These files are the user's work (routes to reload, runs and logs as evidence for the report,
exports for a spreadsheet), so they go where the user looks and backups reach, not in hidden
AppData. The same folder is used from source and from the executable. App-only settings, if
ever needed, go in `%LOCALAPPDATA%\BoatCompanion\`. Tests always use a temporary folder.

### 3.3 Session log format

One file per backend start, like the sensor rig's console log. A few `#` header lines (app
version, protocol, **which link: sim / ble**, column names), then one line per event:

```
<PC time, UTC ISO 8601>  TAB  <sample label>  TAB  <kind>  TAB  <text>
```

Kinds: `RX` (a line from the boat, unchanged), `TX` (a line sent to the boat, unchanged),
`INFO` (link and app events), `WARN` (bad or unknown data), `NOTE` (user note), `LABEL`
(sample label set). Flushed after every line. Simulator sessions are marked in the header, so
they are never mistaken for real ones.

## 4. Decisions

### 4.1 Protocol v1 (agreed 6 Dec 2026)

**We design the protocol** (no outside format to follow) **and the boat-side library**
BoatLink that speaks it. A teammate puts BoatLink into the boat's navigation firmware, so it
is as simple to use as BacteriaSensor (one header, `begin` / `update`, plain C) and calls
BacteriaSensor directly. `docs/PROTOCOL.md` is v1 (`proto` = 1), agreed after three rounds of
proposals. Its main decisions:

- Nordic UART Service over BLE (no wired link, 4.7); one JSON line per message, ASCII,
  at most 768 bytes boat → app and 256 bytes app → boat; routes and run files in chunks with
  length and CRC-32.
- The safety rules live in BoatLink, not in the boat code: the boat code drives only while
  `boatlink_may_drive()`.
- A shared key (`SPRO3G11D`, built in, never typed) with a challenge and answer; E-stop is never
  locked. Weak by design (the key is in our source), stated in PROTOCOL.md section 4.
- Arm needs a route, a working SD card and a GPS fix inside the geofence; "arm without GPS
  fix" (a checkbox shown after a `no_fix` refusal) for indoor tests. No SD card, no mission.
- The boat code decides where to sample (its turbidity sensor; nothing about why is sent),
  what to do when GPS is lost and what to do when the SD card fails on a mission.
- Telemetry every 0.5 s. E-stop does not wait for it: the boat acts on arrival and the `ack`
  confirms it.
- No waypoint or geofence limit (proof of concept): only the board's memory.
- SD card: 3.3 V SPI module, the ESP32 core's `SD` library; run files and an index on the card.

The app and the simulator speak v1 since M9; the temporary protocol `temp-1` is gone (it is
in the git history). All message names live in `backend/protocol.py` and
`frontend/src/api/protocol.ts`.

### 4.2 Route: start, end, waypoints, geofence

- A **route** = **start** point + ordered **waypoints** + **end** point + **geofence**
  polygon. The boat drives start → waypoints → end. All of it is made in the app, saved in one
  GeoJSON file and uploaded together.
- **End of mission:** the boat goes to the end point, **disarms itself**, and sends the rest
  of the run data if the app is in range and has not received everything yet.
- **No maximum mission time.**
- The boat stores the geofence and **enforces it itself**, also when out of range. What it
  does on a breach is the boat's decision (probably stop); the app only shows what the boat
  reports.
- Arm is one click without a dialog (UI concept v3). The Start confirmation shows the route
  name, number of waypoints, distance, geofence and what happens at the end.

### 4.3 Making a route: checklist and checks

The Mission page shows a checklist. The order is a recommendation; the user can jump between
steps at any time:

1. **Start and end point**: click to place, drag to move.
2. **Route**: add, drag, insert and delete waypoints. Or **cover an area**: draw a polygon,
   choose the line spacing (default 10 m), Generate: the waypoints become back-and-forth
   lines over the area (direction with the fewest lines, starting at the corner nearest
   Start). Options: **criss-cross** (drive the area again at +90°, then +45°, +135°) and
   **passes** (repeat the whole pattern, each starting where the last ended). It replaces the
   waypoints (undoable). Lines run edge to edge, so on a concave area
   a line can leave it; the app says so. The area is saved in the route file, never uploaded.
3. **Geofence**: "Auto-generate" makes one from the route with a margin (default 20 m,
   adjustable); the user then edits it: drag corners, insert corners (diamond on an edge),
   delete corners. It is the convex hull of start, waypoints and end, pushed outwards by the
   margin: simple and always valid; it may include land, which the user cuts away by editing.

Layout: map, waypoint table and side panel are resizable; the Plan panel and the table can be
collapsed to a thin strip (the Live panel cannot: it holds DISARM). The three Plan steps are
open by default; clicking a step's name folds it, choosing a tool reopens its step. Compact,
for mouse and keyboard on a laptop / desktop, not touch. Zoom: a wheel notch = one level; a
trackpad pinch zooms smoothly (quarter levels), replacing Leaflet's wheel zoom, which jumped
two levels. Both are animated like the +/- buttons, so tiles never blank out.

Map editing (M4 refinements): a map click only adds a point while a **tool** is on (toolstrip
or keys S / E / R / A / G; Esc turns it off), so panning never adds points. Click a marker to
select it (also from the table), Delete removes it; right-click opens a small menu (edit
position, copy coordinates, insert after, delete). Ctrl+Z / Ctrl+Y undo and redo. Map, table
and side panel are resizable (sizes kept in the browser). The map has a place search (names
via Nominatim, needs internet; coordinates are read locally) and a BOAT button that centres
on the boat. The boat's track is drawn in the Live view only; going back to Plan clears it
(unless the boat is still on a mission).

Each step shows a tick when its checks pass. **Export (GeoJSON / GPX) and upload stay disabled
until every check passes**; the failed checks are listed in plain words. Saving an unfinished
route as a draft is allowed, so work is never lost.

Checks (geometry of the user's own route only; no land / water check):

- start and end are set; at least one waypoint;
- the geofence has at least 3 corners and its edges do not cross each other;
- start, end and every waypoint are inside the geofence;
- every leg (start → waypoint 1 → … → end) stays inside the geofence (does not cross an edge);
- no two consecutive points are the same point;
- within the limits of the protocol (maximum number of waypoints and geofence corners).

These checks live in one TypeScript module with unit tests. The boat should refuse a route
that fails the same checks (its own decision).

### 4.4 Sensor data

- The boat **always sends all sensor data**: every reading, test result, detection result with
  its per-run details, calibration status and points. The app logs all of it.
- v1 sensor messages carry the BacteriaSensor library's structs (PROTOCOL.md section 9); the
  app shows `says`, `text` and `reason`, never interprets them. The one number it picks out is
  `cyano` (vs `cyano_min`) as "signal".
- The Sensor page commands (LED test, single reading, test run, calibration, gain / test
  power) do not change *what* is sent. They make the boat **measure when asked** instead of
  deciding by itself when to measure. The resulting data arrives the same way as always.
- Every v1 sensor message fits one 768-byte line; BLE packets are joined by the receiver
  (PROTOCOL.md section 2).

### 4.5 Run data format: JSON Lines

Run data (downloaded from the boat or imported from the SD card) is **JSON Lines**: one JSON
object per line, with the same type field `t` and the same message shapes as the live link.

- One parser for live telemetry, run download and SD import; the session log already holds
  the same lines.
- A run mixes record types (positions, state changes, readings, detection results with nested
  per-run details, events). CSV would need one wide table full of empty cells, or several files.
- Self-describing: a new field does not break old files, and one damaged line is skipped
  without losing the rest.
- The boat side already writes JSON lines on the sensor bench (`snprintf` into a buffer).
- Cost: roughly 2–3× larger than CSV. A 30-minute run is a few hundred kB: nothing on an SD
  card, and it should download over BLE in well under a few minutes (to be measured).
- CSV stays the **export** format (CLAUDE.md), made by the app from the JSON Lines file.

### 4.6 Bacteria map overlay (M12, done as a demonstration)

Built on the Runs map, developed against simulated runs (there is no real data yet). It shows
what such a map could look like; it is not a validated product.

- **Dots:** every sample is a circle at the position the boat sent, coloured by the boat's
  answer: cyanobacteria red, other algae green, clear blue, uncertain yellow. The "boat says"
  badges on the other pages use the same coloured dot next to the word.
- **Heat map** (a toggle on the map, off by default, remembered): the boat's cyano signal
  `cyano / cyano_min` of each `sample` (its own threshold = 1) interpolated over the whole geofence by
  simple kriging: a Gaussian covariance with ~45 m reach and a small nugget (smoothing), so
  the surface passes near the samples and is smooth between them. Far from samples it settles
  at the run's lower quartile (at most the threshold), so clear water is the background and
  only places with signal stand out (no rings around clear samples). Colours: the Turbo
  spectrum, blue (none) → green / yellow (around the boat's threshold) → red (2× and more),
  no fading; drawn under the track and dots at 55 % opacity. Labelled on the map
  "visualisation, not measured"; the "?" says how it is made. Samples without these two
  values are left out; more than 400 samples are averaged into small squares first.
- Limits: few samples give a rough picture; the fit knows nothing about currents, depth or
  time (a run's samples are minutes apart); the 45 m reach is a guess, not fitted to data; the
  scale assumes the boat's `cyano` and `cyano_min` (BacteriaSensor's signal and threshold, in
  percent) are comparable across a run.
  Revisit with real runs.

### 4.7 No wired link (decided 7 Dec 2026)

The ESP32-S3 dev board arrived before any wired test was needed, so the planned wired D1 mini
link (`boat_link/serial`) was dropped: **Bluetooth LE from the start**. USB only powers the
board (and gives the 5 V for the sensor LEDs) and shows debug output on the serial monitor.

### 4.8 `firmware/`: BoatLink (M10 / M11)

`firmware/lib/BoatLink/` is the boat side of PROTOCOL.md, built like BacteriaSensor: one
header (`BoatLink.h`: settings, then every function with a comment), `boatlink_begin()` /
`boatlink_update()`, internals in `src/internal/`, and all board access in one file
(`bl_hw_arduino.cpp`) behind a portable interface (`bl_hw.h`), so the PC unit tests
(`pio test -e native`) run the real library on a fake board.

- Bluetooth: the ESP32 Arduino core's own `BLEStream` (NUS, NimBLE); no extra library. One app
  at a time: a second one is dropped and advertising stops while the app is connected. Bytes
  from any other connection are ignored.
- E-stop: noticed in the Bluetooth receive handler, so `boatlink_may_drive()` is false before
  the next `loop()`.
- SD card: the core's `SD` library on its own SPI pins; checked every 2 s, tried again every
  5 s while not on a mission. Route and run counter: LittleFS (flash).
- `firmware/src/main.cpp` is a bench "boat" for the dev board: fake GPS (console), buttons for
  sample / target reached / stop switch, no motors. The boat code (boat repo) replaces it.
- Pins: `firmware/platformio.ini` (dev board) and PROTOCOL.md 10.1 (Nano ESP32).

### 4.9 User interface (concept v3, `docs/ui-concept/`)

- **Look:** dark by default (the map stays light), laid out like ground-control software
  (big map, instrument panel with large coloured numbers, page buttons in the toolbar), with
  a classic-Windows touch (square corners, bevels, caption bars, group boxes, status bar,
  Tahoma). Yellow = ARMED / Arm; purple `#9C00FF` is the third colour (selection, active page,
  caption bars, the boat's track).
- **Mission has two views:** Plan (route, checklist, waypoint table, upload, Arm) and Live
  (instruments, Start, Disarm, track, messages). The view follows the arm state the boat
  reports: it switches to Live when the boat reports ARMED. A small switch in the panel
  caption changes the view by hand (not the intended way, so it is kept out of the way).
  Decided: after disarm, E-stop or the end of the mission it stays in Live (to keep showing
  where the boat is) until the user switches back. A banner under the arm state then shows
  how it ended, from the boat's event (mission complete / stopped by E-stop / left the
  geofence / abandoned by disarm; mode STOPPED alone if the event was missed), pulsing when it
  appears and kept until the boat is armed again; the "Plan view" switch is highlighted too.
- **Arm** = one click, no dialog. **Start** = only after arming, one confirmation dialog.
  **Disarm** = one click, stops the boat at once. No other pop-ups: refusals and errors are
  shown inline.
- **Resizable:** the side columns of every page (Mission, Telemetry, Sensor, Runs) are dragged
  wider or narrower by the bar beside them (double-click resets); sizes are kept in the browser.
- **Little text:** screens show labels and values; explanations sit behind small "?" buttons
  that show a short tooltip on hover or click. Tooltips and the right-click menu float above
  everything (map controls included).

### 4.10 Runs page (M7)

- **Complete** means checked by the app, never judged: a download is complete only when every
  chunk arrived and length and CRC-32 match the boat's `run_end`; an SD file when it ends with
  its `run_close` record and the line count in it matches. Anything else is INCOMPLETE and
  says why.
- A broken download keeps its chunks (`partial.json`) and resumes from the first missing one,
  also after a restart. A checksum mismatch throws the chunks away (we cannot tell which one is
  wrong). An incomplete run can still be reviewed: what arrived without a gap.
- The page asks the boat for its runs when it is opened and on "Check"; never by itself on a
  reconnect. One download at a time; the boat refuses the run it is still recording.
- The same run imported again from the SD card is recognised (same id and CRC) and not stored
  twice. A download started after an SD import of the same run replaces it once a chunk
  arrives (the newest action wins); a download that gets nothing leaves it alone.
- Review: the boat's route, geofence and track; each sample at the position the boat sent,
  shape + colour = the boat's answer (as the badges elsewhere), with a tooltip of its values.
  Exports are also written into the run's folder; "Open folder" shows it.
- The bacteria overlay (dots + heat map) is described in 4.6.
- Download pieces: every piece but the last must be exactly 300 bytes (PROTOCOL.md 10.4). A
  piece of another length lost bytes on the way: it is dropped and asked for again; a wrong
  total length drops only the last piece. Only a CRC mismatch with full pieces starts over.

### 4.11 Online demo (`server/`, decided 14 Dec 2026)

- For people without the boat (the teacher): the same app on a free web host, started with
  `python -m app --demo`: simulated boat only, all interfaces, port from `$PORT`, pages from
  its own address accepted (same-site Origin check), no "Open folder", SD imports up to 5 MB.
  The top bar says ONLINE DEMO. No separate copy of the code: a demo can never drift from the app.
- Hosting: Render, free plan, Docker (`server/Dockerfile`, `render.yaml`). It sleeps after
  15 idle minutes (about a minute to wake) and loses its data on every restart: fine for a demo.
- One shared simulated boat, no login: anyone with the link drives the same boat. Acceptable
  for a demo of a simulator; it can never reach hardware.

### 4.12 Sensor chart scale

- Like the bench rig's fs / fs/2 / fs/4 / fs/8: the chart's top can be full scale down to
  1/256, or "fit largest bar" (rounded up to 1, 2, 5 × 10ⁿ), with an optional log scale.
  Display only (an allowed scaling): the axis is labelled in counts, bars above the top are
  clipped with an arrow, the table and tooltips keep the raw counts. Kept in localStorage.

### 4.13 Boat settings (`b_set` / `b_cfg`, decided 15 Dec 2026)

- A few whole-number settings the boat code declares (`boatlink_add_setting`) and the app may
  change while connected, also on a mission (PROTOCOL.md 5.4). The boat reports them with
  their ranges (`b_cfg`); the app only offers the names the boat reported and shows the
  boat's values, never what it sent. Optional, so `proto` stays 1. Kept until restart.
- The simulator has one: `smp_m` (a sample every N metres, default 45). Its samples are now
  distance-based, like the bench demo.

### 4.14 Bench demo firmware (`bench_firmware/`, decided 15 Dec 2026)

- A separate PlatformIO project for the Nano ESP32 with the boat's real parts on a bench:
  BoatLink, bacteria sensor, motors (L298N, differential steering), turbidity, compass, IMU,
  GPS time. Only the position is simulated (`lib/DemoNav`): at the route's start, turn on the
  spot, drive at 3 m/s, sample every `smp_m` metres, disarm at the end point.
- Honest about it: notes "bench demo: simulated GPS position" on connect and at start.
  Settings `motor_pct` (50) and `turn_pct` (30), both 20–100 % (the motors do not spin below
  20 %), `smp_m` (10). Motor changes are ramped (50 %/s) and the simulated speed accelerates
  and brakes at 1 m/s², turning at 20°/s; disarm / E-stop still stop the motors at once.
  Motor test from the app (`m_test`, PROTOCOL.md 5.5, added 16 Dec 2026): Left / Right / Off in
  the Boat settings box, only while disarmed; BoatLink ends it after 20 s, on any mode change,
  E-stop or link loss. Optional, so `proto` stays 1; the simulator answers it too. Turbidity only on Serial (every 1 s), not sent to
  the app: notes would flood the logs (as telemetry it would need a protocol change).
- Uses `../firmware/lib`, so the protocol code is the same as the boat's. A starting point for
  the real boat code (swap DemoNav's position / heading for the GPS / compass).

## 5. Route file (GeoJSON, draft)

One `FeatureCollection` per route, with a `role` property on each feature:

| Feature | Geometry | Notes |
|---|---|---|
| `start` | `Point` | where the mission starts |
| `waypoints` | `LineString` | ordered; the coordinates are the waypoints |
| `end` | `Point` | where the boat finishes and disarms |
| `geofence` | `Polygon` | the boat must stay inside |
| `area` | `Polygon` | optional: the area for "cover area" (planning aid, not uploaded) |

Plus route-level properties: name, created time, geofence margin, `draft: true` while checks
fail. GeoJSON uses `[lon, lat]` order; the app uses `lat` / `lon` names everywhere else. GPX
export writes start, waypoints and end as a route.

## 6. Milestones

| # | Milestone | Needs hardware |
|---|---|---|
| M0 | Workspace, tools, dependencies | no (done) |
| M1 | Backend skeleton: `--sim`, data folder, session log, hub, WebSocket, `/api/status`, `boat_link` interface + `sim`, minimal SimBoat (hello, telemetry, ping), tests | no (done) |
| M2 | Simulator: states, arm / start / disarm / E-stop rules, refusals, route upload, follows the route, disarms at the end, geofence stop, link loss; E-stop re-send and route upload in the backend | no (done) |
| M3 | Frontend shell: pages, connection status, E-STOP bar (re-send state, confirmed / unreachable), stale marking | no (done) |
| M4 | Mission page: map, checklist (start / end, route, geofence proposal + editing), checks, save / load / export, upload, Plan / Live views (switch on ARMED), Arm (one click), Start confirmation, Disarm, live track | no (done) |
| M5 | Telemetry page: boat state tiles with age, out-of-range banner, link details, session log with filters, notes and sample label | no (done) |
| M6 | Sensor page + canned sensor data in the simulator: LED test, single reading, test run with the boat's confirmation runs, calibration with progress and grid, gain / LED power, refusals inline; latest sample in Live and Telemetry | no (done) |
| M7 | Runs page: download (sim), completeness check, review on map, SD import, export GeoJSON / GPX / CSV | no (done) |
| M8 | Desktop executable | no (done) |
| M9 | Protocol v1 (agreed in `PROTOCOL.md`) in the backend, frontend and simulator: key, `time`, arm without fix, `no_sd`, new sensor messages, no route limits; `temp-1` removed | no (done) |
| M10 | BoatLink library (boat side of protocol v1) + bench sketch on the ESP32-S3 dev board, PC unit tests; no wired link (4.7) | ESP32-S3 (built and unit-tested; hardware test by the user) |
| M11 | `boat_link/ble` (bleak), `--ble` | ESP32-S3 (tested with a fake client; real link test by the user) |
| M12 | Stretch: bacteria map overlay | no (done, demonstration) |
| M13 | Online demo (`--demo`, Docker, Render) and the sensor chart scale | no (done; deployment by the user) |
| M14 | Boat settings (`b_set` / `b_cfg`) in the protocol, BoatLink, simulator and app; bench demo firmware (`bench_firmware/`, Nano ESP32, simulated GPS) | Nano ESP32 (built and unit-tested; wiring and hardware test by the user) |

The executable (M8) can move earlier if a demo needs it.

## 7. Testing

- **Backend (pytest), simulator only:** protocol encode / decode and limits, session log,
  chunking and completeness checks, the safety state machine (disarmed at boot, arm before
  start, E-stop re-send, disarm at the end), the simulator, the hub and WebSocket.
- **Frontend (Vitest):** message handling, route checks, geofence proposal, E-STOP states,
  stale timers.
- **Manual:** every feature in Firefox / Zen first, then Chrome and Edge.
- **Hardware:** the user tests on real boards and reports back.

## 8. Known pitfalls

- Opening the dev board's COM port (serial monitor) can **reset the board** (DTR / RTS
  auto-reset), so it reboots disarmed. Harmless on the bench; never something the app does.
- Windows caches a Bluetooth device's GATT table. `BleLink` asks for a fresh one on every
  connect, so re-flashed firmware is seen correctly. If Windows still misbehaves: remove the
  board in Windows' Bluetooth settings (we never pair, but Windows may remember it).
- `BLEStream::write()` (ESP32 core) reports a notification the stack had no buffer for as
  sent: in a burst (a run download) bytes were lost and chunks garbled (bench test, 7 Dec
  2026). BoatLink uses `writeTo()` for its one connection, which stops there; the app also
  rejects a run chunk whose length is not 300 (the last: 1 … 300) and asks for it again.
- The dev board's debug output goes to the USB port marked **COM / UART**; the other one
  (USB, native) shows nothing with the default settings.
- A terminal or VS Code window opened before Node.js was installed does not see `node` / `npm`:
  restart VS Code.
- TypeScript 7 is the new native compiler. If an editor feature or tool misbehaves with it,
  pinning TypeScript 5.x is the fallback.
- No offline maps: at the lake the map background may be missing; everything else must still work.
- Bluetooth range only: out of range the app cannot reach the boat, including E-stop. That is
  why the geofence and the end-of-mission behaviour live on the boat.
- Any web page open in the browser can reach `localhost`, and browsers do not apply CORS to
  WebSockets. So the backend checks the `Origin` of every connection that can act on the
  boat (our own pages and the Vite dev server only); tests and scripts send no Origin.
- The simulated boat's first telemetry goes out before the link is up and is lost, as over a
  real radio; the first telemetry the app sees comes one period later.

## 9. Open questions

1. ~~Which ESP32-S3 module the dev board has~~: N16R8 (16 MB flash, 8 MB octal PSRAM), set in
   `platformio.ini` (7 Dec 2026).
