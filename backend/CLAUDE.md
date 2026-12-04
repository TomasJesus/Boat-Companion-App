# backend/

## Commands (run in this folder, Windows paths; on macOS/Linux use `.venv/bin/python`)
- Setup: `python -m venv .venv` then `.venv\Scripts\python -m pip install -r requirements.txt`.
- Run with the simulated boat: `.venv\Scripts\python -m app --sim` (safe to run any time).
- Real boat: `.venv\Scripts\python -m app`. Uses Bluetooth (scan / connect), so only when asked.
- Tests: `.venv\Scripts\python -m pytest` (simulator only, never real hardware).

## Layout (planned, see docs/PLAN.md; not written yet)
- `app/`: FastAPI app. Entry point (`__main__.py`, `--sim`), REST for routes / runs / logs,
  the one WebSocket that pushes live data, the session log, serving the built frontend.
- `boat_link/`: the only code that talks to the boat. Interface: `connect`, `disconnect`,
  `send(message)`, events `message`, `connected`, `disconnected`, `error`.
  Implementations: `ble` (bleak) and `sim` (wraps `sim/`).
- `sim/`: simulated boat (states, arm / start / E-stop rules, refusals, link loss, timing,
  canned sensor data).
- `tests/`: pytest. Protocol encode / decode, chunking, safety state machine, simulator.

## Rules
- `ble` and `sim` share one interface. The rest of the app must not know which it has.
- Bluetooth I/O never blocks the event loop (async only).
- Protocol names (message types, fields, commands) live in one module, taken from docs/PROTOCOL.md.
- Bad or unknown messages go to the log and never crash the app.
- The session log writes every message to and from the boat unchanged, flushed per line.
- The simulator imitates behaviour; it does not reimplement navigation or detection.
- Type hints everywhere. New dependencies go in `requirements.txt`, pinned.
