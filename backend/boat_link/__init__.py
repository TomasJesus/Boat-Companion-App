"""The only code that talks to the boat.

`BoatLink` (base.py) is the interface; implementations: `SimLink` (sim.py) now, `serial`
(wired D1 mini, testing only) and `ble` later. See docs/PLAN.md section 2.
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
