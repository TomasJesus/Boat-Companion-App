"""Entry point of the desktop executable: the backend with the simulated boat, opened in the
default browser. Extra command-line options go through (e.g. --data-dir, --port, --sim-fast).

Only the simulated boat exists until the wired / Bluetooth links (M10 / M11); the app shows
"SIMULATED BOAT" in its top bar.
"""

import sys

from app.__main__ import main

if __name__ == "__main__":
    code = main(["--sim", "--open", *sys.argv[1:]])
    if code and getattr(sys, "frozen", False):
        input("\nThe app did not start (see above). Press Enter to close this window.")  # keep the message readable
    sys.exit(code)
