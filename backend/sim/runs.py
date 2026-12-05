"""The simulated boat's SD card: one run file per mission (JSON Lines, PROTOCOL.md section 6).

A run starts at "start" and closes when the boat stops (end point, E-stop, geofence, disarm).
It holds everything the boat sent plus its own position records, also while out of range:
the SD card is the complete record, the app's live log only a partial copy.
"""

import datetime
from typing import Any

import protocol as p

KEEP_RUNS = 20  # the card keeps the newest runs


class SimRun:
    def __init__(self, run_id: str, ms: int, route_id: str | None, route: dict[str, Any]) -> None:
        self.id = run_id
        self.ms = ms
        self.end_ms: int | None = None
        self.done = False
        self.lines: list[str] = []
        self.add({"t": p.RUN_HEADER, "id": run_id, "ms": ms, "route": route_id,
                  "start": route["start"], "end": route["end"], "fence": route["fence"]})
        wp = route["wp"]
        for i in range(0, len(wp), p.RUN_WP_PER_LINE):
            self.add({"t": p.RUN_WP, "i": i, "wp": wp[i : i + p.RUN_WP_PER_LINE]})

    def add(self, msg: dict[str, Any]) -> None:
        if not self.done:
            self.lines.append(p.encode(msg))

    def close(self, ms: int, why: str) -> None:
        if self.done:
            return
        self.add({"t": p.RUN_CLOSE, "ms": ms, "why": why, "lines": len(self.lines)})
        self.done, self.end_ms = True, ms

    def text(self) -> str:
        return "".join(line + "\n" for line in self.lines)

    def info(self) -> dict[str, Any]:
        text = self.text()
        return {"id": self.id, "ms": self.ms, "end_ms": self.end_ms, "lines": len(self.lines),
                "len": len(text.encode("utf-8")), "crc": p.crc32_hex(text), "done": self.done}


def run_id(ms: int, taken: set[str]) -> str:
    """r + UTC start time, e.g. r251205_140237 (a second run in the same second gets _2)."""
    base = "r" + datetime.datetime.fromtimestamp(ms / 1000, datetime.timezone.utc).strftime("%y%m%d_%H%M%S")
    rid, n = base, 2
    while rid in taken:
        rid, n = f"{base}_{n}", n + 1  # still at most 16 characters
    return rid
