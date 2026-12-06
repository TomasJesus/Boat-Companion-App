"""Start the backend:  python -m app --sim  [--data-dir PATH] [--port N] [--open]

Listens on 127.0.0.1 only. --open is the desktop way (desktop/launcher.py): pick a free port,
or reuse this app if it already runs, and open the default browser once it answers. For now only the simulated boat exists; the wired (D1 mini) and
Bluetooth links come in milestones M10 / M11 (docs/PLAN.md).
"""

import argparse
import logging
import sys
from pathlib import Path

import uvicorn

import protocol
from app import __version__
from app.hub import Hub
from app.launch import choose_port, frontend_dist, open_when_ready, set_console_title
from app.paths import prepare
from app.server import create_app, local_origins
from app.session_log import SessionLog
from boat_link.sim import SimLink
from sim.boat import SimBoat

DEFAULT_PORT = 8765
HOST = "127.0.0.1"  # local only: this is a desktop app, never a server


def parse_args(argv: list[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(prog="python -m app", description="Boat companion app backend")
    parser.add_argument("--sim", action="store_true", help="use the simulated boat")
    parser.add_argument("--data-dir", type=Path, default=None,
                        help="folder for routes, runs and logs (default: Documents/BoatCompanion)")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help=f"default {DEFAULT_PORT}")
    parser.add_argument("--sim-fast", type=float, default=1.0, metavar="N",
                        help="simulated time runs N times faster (default 1)")
    parser.add_argument("--sim-dropouts", action="store_true",
                        help="the simulated boat goes out of range now and then")
    parser.add_argument("--open", action="store_true",
                        help="open the app in the default browser (and reuse a running one)")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if not args.sim:
        print("Only the simulated boat exists so far (wired / Bluetooth links: M10 / M11).\n"
              "Start with:  python -m app --sim", file=sys.stderr)
        return 2

    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    if args.sim_fast <= 0:
        print("--sim-fast must be more than 0", file=sys.stderr)
        return 2
    port = args.port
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
    link = SimLink(SimBoat(time_factor=args.sim_fast), dropouts=args.sim_dropouts)
    log = SessionLog(paths.logs, link_kind=link.kind, link_description=link.description,
                     proto=str(protocol.PROTO))
    if not log.ok:
        print(f"WARNING: cannot write the session log in {paths.logs}: {log.error}", file=sys.stderr)

    hub = Hub(link, log, data_root=paths.root)
    frontend = frontend_dist()
    if not (frontend / "index.html").is_file():
        print(f"WARNING: no built frontend in {frontend} (cd frontend && npm run build)", file=sys.stderr)
    app = create_app(hub, allowed_origins=local_origins(port), frontend_dir=frontend,
                     routes_dir=paths.routes, runs_dir=paths.runs)

    print(f"Boat companion app {__version__}  (SIMULATED boat, protocol {protocol.PROTO})")
    print(f"  open    http://{HOST}:{port}")
    print(f"  data    {paths.root}")
    print(f"  log     {log.path}")
    if args.sim_fast != 1 or args.sim_dropouts:
        print(f"  sim     time x{args.sim_fast:g}, dropouts {'on' if args.sim_dropouts else 'off'}")
    if args.open:
        set_console_title("Boat Companion - close this window to stop the app")
        print("  Close this window (or press Ctrl+C) to stop the app.")
        open_when_ready(f"http://{HOST}:{port}")
    uvicorn.run(app, host=HOST, port=port, log_level="warning")
    return 0


if __name__ == "__main__":
    sys.exit(main())
