"""The only code that talks to the boat.

`BoatLink` (base.py) is the interface; implementations: `SimLink` (sim.py, the simulated
boat) and `BleLink` (ble.py, the real boat over Bluetooth LE with bleak). See docs/PLAN.md
section 2.
"""

from .base import (
    BoatLink,
    LinkBadLine,
    LinkConnected,
    LinkDisconnected,
    LinkError,
    LinkEvent,
    LinkMessage,
)

__all__ = [
    "BoatLink",
    "LinkBadLine",
    "LinkConnected",
    "LinkDisconnected",
    "LinkError",
    "LinkEvent",
    "LinkMessage",
]
