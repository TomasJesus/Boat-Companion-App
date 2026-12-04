# Plan: boat companion app

> **Status: skeleton, 4 December 2026.** Only what CLAUDE.md already states is filled in. When
> a decision is made, record it here so this file stays the current picture, not a history.
> Background on the wider boat project is in `docs/PROJECT.md`; the app ↔ boat contract is
> `docs/PROTOCOL.md`.

## 1. Goal and scope

A desktop app (web UI + local Python backend) for the autonomous water-sampling boat: plan a
route, upload it, arm / start / E-stop, watch live telemetry in Bluetooth range, calibrate and
diagnose the bacteria sensor, review a run afterwards. A proof of concept for the student
project, not a product.

## 2. Architecture

See the diagram in `CLAUDE.md`. Browser ↔ FastAPI backend on localhost (HTTP + one
WebSocket) ↔ boat over Bluetooth LE (`backend/boat_link/`, or `backend/sim/` with `--sim`).

## 3. Technology choices

| Part | Choice | Status |
|---|---|---|
| Backend | Python 3.11+, FastAPI, uvicorn | decided |
| Bluetooth LE | bleak | decided |
| Frontend build | Vite | decided |
| Map | Leaflet + online OSM tiles | decided |
| Packaging | PyInstaller | decided |
| Frontend language | JavaScript or TypeScript | open |
| Frontend test runner | | open |
| Where logs / routes / runs are stored (dev and in the executable) | | open |

## 4. Open decisions

| # | Decision | Status |
|---|---|---|
| 1 | Protocol (route upload, arm / disarm / start / E-stop, telemetry, sensor, run download, errors) | open |
| 2 | Boat-side limits while armed and out of range (geofence, max mission time, end behaviour) | open |
| 3 | What the boat sends for the Sensor page, in telemetry vs. on request | open |
| 4 | Run data format (CSV lines vs. JSON) | open |
| 5 | Stretch: bacteria map overlay on the Runs page | open |

## 5. Milestones

Not written yet.

## 6. Testing

Automated (simulator only): protocol encode / decode, chunking and completeness checks, the
safety state machine (disarmed at boot, arm before start, E-stop re-send), the simulator.
Manual: every feature in Firefox first; the real boat is tested by the user.

## 7. Known limits

- No offline maps: at the lake the map background may be missing.
- Bluetooth range only; out of range the app cannot reach the boat (including E-stop).
