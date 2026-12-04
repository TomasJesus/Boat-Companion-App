# frontend/

## Commands (run in this folder; not set up yet)
- Setup: `npm install` (`package-lock.json` is committed).
- Dev: `npm run dev` (Vite; proxies API / WebSocket to the backend on localhost).
- Tests: `npm test`.
- Build: `npm run build` -> `dist/`, which the backend serves.

## Layout (planned, see docs/PLAN.md)
- Pages: Mission (Leaflet map, waypoints, routes, upload, Arm / Start / Disarm, live track),
  Telemetry, Sensor, Runs.
- E-STOP lives outside the pages, so it stays visible on every page and above every dialog.
- One module talks to the backend (REST + WebSocket). Pages never fetch on their own.

## Rules
- Firefox / Zen first, then Chrome and Edge.
- No browser hardware APIs (Web Bluetooth, Web Serial, WebUSB, WebHID).
- All dependencies bundled by Vite; no CDN at run time.
- OSM tiles with "© OpenStreetMap contributors"; never prefetch tiles. The map must work
  without tiles (route, boat, samples still drawn).
- Show the boat's reported arm state, never what the app last sent. Mark stale data clearly.
- The app displays, the boat decides: no computing, filtering or judging of sensor data.
- JSDoc or TypeScript types.
