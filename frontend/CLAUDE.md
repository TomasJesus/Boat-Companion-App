# frontend/

## Commands (run in this folder)
- Setup: `npm install` (`package-lock.json` is committed). Node.js 26 is in
  `C:\Program Files\nodejs`; if `npm` is not found, restart VS Code.
- Dev: `npm run dev` (Vite on http://localhost:5173; proxies `/api` and `/ws` to the backend
  on 127.0.0.1:8765, so start the backend with `--sim` first).
- Tests: `npm test` (Vitest, once) / `npm run test:watch`. Type check: `npm run typecheck`.
- Build: `npm run build` -> `dist/`, which the backend serves at http://127.0.0.1:8765.

## Layout (docs/PLAN.md 2.4)
- `src/main.ts`: shell (top bar, pages by URL hash, status bar, 0.5 s tick).
- `src/api/`: `protocol.ts` (every protocol v1 name and message type, docs/PROTOCOL.md),
  `envelopes.ts` (browser <-> backend messages), `connection.ts` (the ONLY module that talks
  to the backend: WebSocket + REST), `runs.ts` (stored run types).
- `src/state/`: `store.ts` (pure reducer), `sensor.ts` (sensor reducer), `stale.ts`,
  `rules.ts` (button and view rules, sensor buttons, mission outcome).
- `src/route/`: plan model, geometry, checks, auto geofence, cover area, coordinate parsing,
  GeoJSON / GPX.
- `src/ui/`: `dom.ts` (`h()` element builder, no framework), `help.ts` ("?" tips, float on
  `<body>`), `menu.ts` (right-click menu), `splitter.ts`, `tile.ts` (instrument tile),
  `says.ts` (the boat's answer as a badge), `panes.ts` (resizable side columns),
  `boatsettings.ts` (the boat's settings box in Plan / Live: only what `b_cfg` reports, plus
  the motor test buttons while disarmed), top bar with
  E-STOP, status bar, number formatting.
- `src/pages/`: `mission/` (map, place search, Plan / Live panels, waypoint table, Start
  dialog), `telemetry/` (state tiles, link, notes / label, log view), `sensor/` (commands,
  channel chart with a display scale (`scale.ts`: full scale … 1/256, fit, log), calibration grid), `runs/` (stored runs, the boat's list with download /
  resume, SD import, run map with the boat's sample dots and the heat map (`heatmap.ts`,
  a labelled visualisation), completeness, exports).
- Tests sit next to the code (`*.test.ts`); shared test data in `src/test/fixtures.ts`.

## Rules
- Firefox / Zen first, then Chrome and Edge.
- No browser hardware APIs (Web Bluetooth, Web Serial, WebUSB, WebHID).
- All dependencies bundled by Vite; no CDN at run time (fonts come from `@fontsource`).
- OSM tiles with "© OpenStreetMap contributors"; never prefetch tiles. The map must work
  without tiles (route, boat, samples still drawn): only vector layers and div icons.
- E-STOP lives in the top bar, outside the pages: visible on every page; the only dialog
  (Start) covers the page area, never the top bar.
- Show the boat's reported arm state, never what the app last sent. Mark stale data clearly.
- Safety decisions (when Upload / Arm / Start / Disarm are possible, the view switch) live in
  `state/rules.ts` as pure, tested functions.
- No pop-ups except the Start confirmation; refusals and errors are inline. Little text on
  screen; explanations go behind a `help()` "?".
- The app displays, the boat decides: no computing, filtering or judging of sensor data.
- Map clicks add points only while a tool is on; Esc turns it off.
- Desktop first (mouse, keyboard, trackpad), not touch: compact controls and text.
- Place search only on Enter (Nominatim policy: no search-as-you-type).
- TypeScript, strict. Unit tests with Vitest; DOM tests use the jsdom environment
  (`// @vitest-environment jsdom` at the top of the file).
