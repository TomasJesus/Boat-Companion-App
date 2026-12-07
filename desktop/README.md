# desktop/

The desktop executable: one file, `BoatCompanion.exe` (PyInstaller, ~17 MB). It holds the
backend, its Python packages and the built frontend. Double-click it: a console window opens
(address, data folder, log file) and the app opens in the default browser. **Close the
window to stop the app.**

## Build (Windows)

From this folder, with the backend's venv and Node.js installed:

```
..\backend\.venv\Scripts\python build.py
```

It builds the frontend (`npm run build`), then runs PyInstaller with `BoatCompanion.spec`.
Result: `desktop\dist\BoatCompanion.exe` (`build\` and `dist\` are not committed).
`--skip-frontend` reuses an existing `frontend\dist`.

## Files

- `launcher.py`: the entry point: `python -m app --sim --open` plus any options given
  (`--ble` instead of the simulator).
- `BoatCompanion.spec`: what goes into the bundle (backend, `frontend/dist`, uvicorn's
  run-time imports).
- `build.py`: frontend build + PyInstaller.

## Behaviour

- The **simulated boat** by default (the top bar says SIMULATED BOAT). `BoatCompanion.exe
  --ble` connects to the real boat over Bluetooth LE (name `Sentinel`; `--ble-name` /
  `--ble-address` to change). The Bluetooth parts of the bundle are not tested yet.
- Port 8765, or the next free one. Started a second time, it opens the running app in the
  browser instead of starting another backend.
- Data goes to `Documents\BoatCompanion\` as when run from source. Options work as on the
  command line, e.g. `BoatCompanion.exe --data-dir D:\demo --sim-fast 20`.
- The exe is not signed: Windows SmartScreen may warn on the first start ("More info" → "Run
  anyway"), and some antivirus programs are wary of PyInstaller one-file programs.
- It starts in a few seconds: a one-file exe unpacks itself to a temporary folder first.
