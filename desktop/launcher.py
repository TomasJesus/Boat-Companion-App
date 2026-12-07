"""Entry point of the desktop executable: the backend opened in the default browser.

Simulated boat by default (the top bar says SIMULATED BOAT). `BoatCompanion.exe --ble` talks
to the real boat over Bluetooth LE. Other options go through (e.g. --data-dir, --port,
--sim-fast, --ble-name).
"""

import sys

from app.__main__ import main

if __name__ == "__main__":
    args = sys.argv[1:]
    which = [] if "--ble" in args or "--sim" in args else ["--sim"]  # never the real boat by surprise
    code = main([*which, "--open", *args])
    if code and getattr(sys, "frozen", False):
        input("\nThe app did not start (see above). Press Enter to close this window.")  # keep the message readable
    sys.exit(code)
