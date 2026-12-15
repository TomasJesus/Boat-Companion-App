"""Start the backend:  python -m app --sim | --ble  [--data-dir PATH] [--port N] [--open]

--sim: the simulated boat. --ble: the real boat over Bluetooth LE (it looks for the boat's name,
"Sentinel" unless --ble-name / --ble-address say otherwise, and connects).
Listens on 127.0.0.1 only, except --demo: the online demo on a server (server/README.md):
simulated boat only, all interfaces, port from $PORT, no "open folder". --open is the desktop way (desktop/launcher.py): pick a free port,
or reuse this app if it already runs, and open the default browser once it answers.
"""

import argparse
import logging
import os
import sys
from pathlib import Path

import uvicorn

import protocol
from app import __version__, runs_store
from app.hub import Hub
from app.launch import choose_port, frontend_dist, open_when_ready, set_console_title
from app.paths import prepare
from app.server import create_app, local_origins, open_in_file_manager
from app.session_log import SessionLog
from boat_link.base import BoatLink
from boat_link.ble import DEFAULT_NAME, BleLink
from boat_link.sim import SimLink
from sim.boat import SimBoat

DEFAULT_PORT = 8765
HOST = "127.0.0.1"  # local only: this is a desktop app
DEMO_HOST = "0.0.0.0"  # --demo: the online demo on a server (simulated boat only)
DEMO_IMPORT_BYTES = 5_000_000  # smaller SD imports on a small shared server


def parse_args(argv: list[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(prog="python -m app", description="Boat companion app backend")
    which = parser.add_mutually_exclusive_group()
    which.add_argument("--sim", action="store_true", help="use the simulated boat")
    which.add_argument("--ble", action="store_true", help="the real boat over Bluetooth LE")
    parser.add_argument("--ble-name", default=DEFAULT_NAME, metavar="NAME",
                        help=f"Bluetooth name of the boat (default {DEFAULT_NAME})")
    parser.add_argument("--ble-address", default=None, metavar="ADDR",
                        help="connect to this Bluetooth address instead of looking for the name")
    parser.add_argument("--data-dir", type=Path, default=None,
                        help="folder for routes, runs and logs (default: Documents/BoatCompanion)")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help=f"default {DEFAULT_PORT}")
    parser.add_argument("--sim-fast", type=float, default=1.0, metavar="N",
                        help="simulated time runs N times faster (default 1)")
    parser.add_argument("--sim-dropouts", action="store_true",
                        help="the simulated boat goes out of range now and then")
    parser.add_argument("--open", action="store_true",
                        help="open the app in the default browser (and reuse a running one)")
    parser.add_argument("--demo", action="store_true",
                        help="online demo on a server: simulated boat only, all interfaces, port from $PORT")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if args.demo:
        if args.ble or args.open:
            print("--demo is the simulated boat on a server: not with --ble or --open", file=sys.stderr)
            return 2
        args.sim = True
    if not (args.sim or args.ble):
        print("Say which boat:  python -m app --sim  (simulated)  or  --ble  (the real boat, Bluetooth)",
              file=sys.stderr)
        return 2

    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    if args.sim_fast <= 0:
        print("--sim-fast must be more than 0", file=sys.stderr)
        return 2
    port = args.port
    host = HOST
    if args.demo:
        host = DEMO_HOST
        port = int(os.environ.get("PORT", port))  # hosting services say which port to use
    if args.open:
        try:
            port, running = choose_port(args.port)
        except OSError as e:
            print(f"Cannot start: {e}", file=sys.stderr)
            return 1
        if running:
            print(f"Boat companion app already runs on http://{HOST}:{port}: opening it in the browser.")
            open_when_ready(f"http://{HOST}:{port}").join()
            return 0

    paths = prepare(args.data_dir)
    link: BoatLink
    if args.ble:
        link = BleLink(name=args.ble_name, address=args.ble_address)
    else:
        link = SimLink(SimBoat(time_factor=args.sim_fast), dropouts=args.sim_dropouts)
    log = SessionLog(paths.logs, link_kind=link.kind, link_description=link.description,
                     proto=str(protocol.PROTO))
    if not log.ok:
        print(f"WARNING: cannot write the session log in {paths.logs}: {log.error}", file=sys.stderr)

    hub = Hub(link, log, data_root=paths.root)
    hub.demo = args.demo
    frontend = frontend_dist()
    if not (frontend / "index.html").is_file():
        print(f"WARNING: no built frontend in {frontend} (cd frontend && npm run build)", file=sys.stderr)
    app = create_app(hub, allowed_origins=local_origins(port), frontend_dir=frontend,
                     routes_dir=paths.routes, runs_dir=paths.runs,
                     open_folder=None if args.demo else open_in_file_manager,
                     same_site=args.demo,
                     max_import_bytes=DEMO_IMPORT_BYTES if args.demo else runs_store.MAX_IMPORT_BYTES)

    boat = "SIMULATED boat" if args.sim else f"Bluetooth boat '{args.ble_address or args.ble_name}'"
    print(f"Boat companion app {__version__}  ({boat}, protocol {protocol.PROTO})")
    print(f"  open    http://{host}:{port}" + ("  (ONLINE DEMO: simulated boat, shared by every visitor)" if args.demo else ""))
    print(f"  data    {paths.root}")
    print(f"  log     {log.path}")
    if args.sim and (args.sim_fast != 1 or args.sim_dropouts):
        print(f"  sim     time x{args.sim_fast:g}, dropouts {'on' if args.sim_dropouts else 'off'}")
    if args.open:
        set_console_title("Boat Companion - close this window to stop the app")
        print("  Close this window (or press Ctrl+C) to stop the app.")
        open_when_ready(f"http://{HOST}:{port}")
    uvicorn.run(app, host=host, port=port, log_level="warning")
    return 0


if __name__ == "__main__":
    sys.exit(main())
