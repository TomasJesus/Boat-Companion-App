"""The simulated boat's SD card: one run file per mission (PROTOCOL.md section 10).

A run starts at "start" and closes when the mission ends (end point, E-stop, geofence,
disarm, the boat's own stop). It holds the boat's telemetry, events and sensor results, also
while out of range: the SD card is the complete record, the app's live log only a partial copy.
A card failure leaves the run unfinished (no run_close): listed with done false.
"""

import datetime
from typing import Any

import protocol as p

KEEP_RUNS = 20  # the card keeps the newest runs


class SimRun:
    def __init__(self, run_id: str, ms: int, clock: str, route_id: str | None, route: dict[str, Any],
                 fw: str, boot: int) -> None:
        self.id = run_id
        self.ms = ms
        self.end_ms: int | None = None
        self.done = False  # closed with run_close
        self.failed = False  # the card failed while recording: no more lines
        self.lines: list[str] = []
        wp, fence = route["wp"], route["fence"]
        self.add({"t": p.RUN_HEADER, "id": run_id, "ms": ms, "clock": clock, "route": route_id,
                  "start": route["start"], "end": route["end"], "n_wp": len(wp), "n_fence": len(fence),
                  "fw": fw, "boot": boot})
        for t, key, points in ((p.RUN_WP, "wp", wp), (p.RUN_FENCE, "fence", fence)):
            for i in range(0, len(points), p.RUN_POINTS_PER_LINE):
                self.add({"t": t, "i": i, key: points[i : i + p.RUN_POINTS_PER_LINE]})

    def add(self, msg: dict[str, Any]) -> None:
        if not self.done and not self.failed:
            self.lines.append(p.encode(msg, limit=None))

    def close(self, ms: int, why: str) -> None:
        if self.done or self.failed:
            return
        self.add({"t": p.RUN_CLOSE, "ms": ms, "why": why, "lines": len(self.lines)})
        self.done, self.end_ms = True, ms

    def fail(self) -> None:
        self.failed = True

    def text(self) -> str:
        return "".join(line + "\n" for line in self.lines)

    def info(self) -> dict[str, Any]:
        text = self.text()
        return {"id": self.id, "ms": self.ms, "end_ms": self.end_ms, "lines": len(self.lines),
                "len": len(text), "crc": p.crc32_hex(text), "done": self.done}


def run_id(ms: int, clock: str, taken: set[str]) -> str:
    """r + UTC start time (r261206_142310) when the clock is known, else b + a counter (b0001).
    A second run in the same second gets _2 (simulator only)."""
    if clock == p.CLOCK_BOOT:
        n = 1
        while f"b{n:04d}" in taken:
            n += 1
        return f"b{n:04d}"
    base = "r" + datetime.datetime.fromtimestamp(ms / 1000, datetime.timezone.utc).strftime("%y%m%d_%H%M%S")
    rid, n = base, 2
    while rid in taken:
        rid, n = f"{base}_{n}", n + 1
    return rid
