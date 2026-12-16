# backend/

## Commands (run in this folder, Windows paths; on macOS/Linux use `.venv/bin/python`)
- Setup: `python -m venv .venv` then `.venv\Scripts\python -m pip install -r requirements.txt`.
- Run with the simulated boat: `.venv\Scripts\python -m app --sim` (safe to run any time).
  Options: `--data-dir PATH` (default `Documents\BoatCompanion`), `--port N` (default 8765),
  `--sim-fast N` (simulated time N× faster), `--sim-dropouts` (random out-of-range periods),
  `--open` (desktop way: free port or reuse a running app, opens the browser; don't use it in
  your own checks, it opens the user's browser).
  For your own checks always pass `--data-dir <scratchpad>` so no test logs land in Documents.
- Real boat: `.venv\Scripts\python -m app --ble` (`--ble-name NAME`, default `Sentinel`, or
  `--ble-address ADDR`). It scans for and connects to Bluetooth devices, so **only when asked**.
- Online demo: `.venv\Scripts\python -m app --demo` (simulated boat only, listens on all
  interfaces, port from `$PORT`, same-site Origin accepted, no "open folder"; server/README.md).
  It binds 0.0.0.0, which can raise a Windows firewall prompt: for local checks run it with
  `app.__main__.DEMO_HOST` patched to 127.0.0.1.
- No wired link (PLAN.md 4.7).
- Tests: `.venv\Scripts\python -m pytest` (simulator only, never real hardware).

## Layout (docs/PLAN.md section 2.1)
- `protocol.py`: protocol v1 (docs/PROTOCOL.md): every name, the line limits, encode /
  decode, the session key (`auth_mac`), route text, CRC-32 and chunking.
- `app/`: `__main__.py` (command line, uvicorn on 127.0.0.1), `launch.py` (desktop start:
  bundled frontend, port choice, browser), `paths.py` (data folder),
  `session_log.py`, `hub.py` (link <-> log <-> browsers, command ids, auto-reconnect, E-stop
  re-send, route upload, boat settings (keeps the last `b_cfg`, sends only known names), the motor test state (status `boat.m_test`), the session with the boat: `hello` → `auth` → `time`, retried while
  the boat does not answer; the browser envelope format is documented at its top), `server.py`
  (FastAPI: `/api/status`, `/ws`, `POST /api/route/upload`, `POST /api/sim/range`, `POST /api/sim/speed`,
  `POST /api/sim/boat` (GPS fix / SD card on or off), saved
  routes `GET /api/routes`, `GET /api/routes/{file}`, `PUT /api/routes/{name}`, `GET /api/geocode?q=`, the built
  frontend from `frontend/dist`), `routes_store.py` (route GeoJSON files: safe file names,
  atomic save, list), `geocode.py` (place search via OSM Nominatim: max 1 request / s,
  identifying User-Agent, cached; tests use a fake fetch, never the internet).
  Runs (M7): `run_data.py` (reads a run file), `runs_store.py` (`runs\<id>\`: run.jsonl,
  meta.json, partial.json; SD import; safe ids), `run_export.py` (GeoJSON / GPX / CSV);
  endpoints `GET /api/runs`, `GET /api/runs/{id}`, `POST /api/runs/{id}/download`,
  `POST /api/runs/import?name=`, `GET /api/runs/{id}/export/{kind}`, `POST /api/runs/{id}/open`,
  `GET /api/sim/sd/{id}` (simulator only). Later: REST for logs.
- `boat_link/`: the only code that talks to the boat. `base.py`: `BoatLink` (`connect`,
  `disconnect`, `send(message)`, `startup` / `shutdown`; events `LinkConnected`,
  `LinkDisconnected`, `LinkMessage`, `LinkBadLine`, `LinkError` to listeners).
  Implementations: `sim.py` (in-process, lines delivered on the next loop turn like a wire);
  `ble.py` (`BleLink`, bleak: scan by name / address, NUS notifications -> lines, writes cut to
  MTU-3 with response, no GATT cache; tests use a fake finder / client, never Bluetooth).
- `sim/boat.py`: `SimBoat`, the simulated boat. Lines in, lines out: session (nonce, key,
  remembered acks), states, arm / start / disarm / E-stop rules and refusals (incl. `no_fix`,
  `no_sd`, arm without fix), route upload, drives straight legs, disarms at the end, stops on
  a geofence breach or lost GPS, heads for the end without an SD card, stands still to sample
  every `smp_m` metres (a boat setting, `b_set` / `b_cfg`, PROTOCOL.md 5.4; default 45),
  answers the motor test (`m_test`, 5.5) with events only (no motors).
  `set_gps` / `set_sd` for tests. `sim/sensor.py`: `SimSensor`, canned sensor data in the v1
  shapes (BacteriaSensor structs; jobs follow sim time).
  `sim/runs.py`: `SimRun`, the simulated SD card (every mission recorded, sent in chunks).
  `sim/geo.py`: flat-earth geometry. `SimLink.set_in_range()` and
  `POST /api/sim/range` take it out of range (PLAN.md 2.3).
- Data folder: `Documents\BoatCompanion\` (platformdirs), `--data-dir` overrides. Tests use
  `tmp_path`, never the real folder.
- `tests/`: pytest (`pytest.ini` sets `pythonpath = .` and asyncio auto mode). `conftest.py`
  has the `sim_link` / `hub` fixtures and helpers (`settle`, `drain`, `log_lines`,
  `square_route`). Timing-based tests use short timeouts; run the suite a few times after
  changing the hub.

## Rules
- `ble` and `sim` share one interface. The rest of the app must not know which it has.
- Bluetooth I/O never blocks the event loop (async only).
- Protocol names (message types, fields, commands) live in one module, taken from docs/PROTOCOL.md.
- Bad or unknown messages go to the log and never crash the app.
- Anything that can act on the boat (WebSocket, later POST endpoints) checks the `Origin`
  header against our own pages (`server.local_origins`; in `--demo` also the site's own
  address, `server.origin_ok`): any website open in the browser can reach localhost.
- Reconnecting never sends a command. Nothing arms or starts except an explicit user action.
- The session log writes every message to and from the boat unchanged, flushed per line.
- The simulator imitates behaviour; it does not reimplement navigation or detection.
- Type hints everywhere. New dependencies go in `requirements.txt`, pinned.
