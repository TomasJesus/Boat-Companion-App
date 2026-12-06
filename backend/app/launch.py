"""Starting the app as a desktop program (desktop/launcher.py, also `python -m app --open`).

- Finds the built frontend: frontend/dist from source, or inside the PyInstaller bundle.
- Picks the port: if this app already runs on it, the browser is just pointed there (a second
  double-click does not start a second backend); if something else uses it, the next free one.
- Opens the default browser once the backend answers, never before.
"""

import json
import socket
import sys
import threading
import time
import urllib.request
import webbrowser
from pathlib import Path
from typing import Literal

HOST = "127.0.0.1"
PORT_TRIES = 10  # default port, then the next 9


def frontend_dist() -> Path:
    """The built frontend: bundled next to the code when frozen, else frontend/dist."""
    bundle = getattr(sys, "_MEIPASS", None)
    if bundle:
        return Path(bundle) / "frontend"
    return Path(__file__).resolve().parents[2] / "frontend" / "dist"


def port_state(port: int, timeout: float = 0.5) -> Literal["free", "ours", "other"]:
    """Is the port free, used by this app, or used by something else?"""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        try:
            s.bind((HOST, port))
            return "free"
        except OSError:
            pass
    try:
        with urllib.request.urlopen(f"http://{HOST}:{port}/api/status", timeout=timeout) as r:
            data = json.loads(r.read())
        return "ours" if isinstance(data, dict) and "proto" in data and "link" in data else "other"
    except (OSError, ValueError):
        return "other"


def choose_port(preferred: int) -> tuple[int, bool]:
    """(port, already running). Raises OSError when no port is free."""
    for port in range(preferred, preferred + PORT_TRIES):
        state = port_state(port)
        if state == "ours":
            return port, True
        if state == "free":
            return port, False
    raise OSError(f"ports {preferred}–{preferred + PORT_TRIES - 1} are all in use")


def open_when_ready(url: str, timeout: float = 30.0) -> threading.Thread:
    """Open the default browser as soon as the backend answers (in the background)."""
    def wait_then_open() -> None:
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            try:
                with urllib.request.urlopen(url + "/api/status", timeout=1):
                    break
            except OSError:
                time.sleep(0.2)
        webbrowser.open(url)

    thread = threading.Thread(target=wait_then_open, daemon=True)
    thread.start()
    return thread


def set_console_title(title: str) -> None:
    """The console window's title (Windows; ignored elsewhere)."""
    if sys.platform == "win32":
        try:
            import ctypes
            ctypes.windll.kernel32.SetConsoleTitleW(title)
        except (AttributeError, OSError):
            pass
