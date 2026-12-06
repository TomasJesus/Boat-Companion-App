"""Reading a run file (JSON Lines, the boat's SD card format; PROTOCOL.md section 10.2).

One parser for downloaded runs and SD imports. It only sorts the boat's records into what
the Runs page draws (route, track, samples, events); it never judges sensor data. A damaged
line is counted and skipped, the rest is kept.
"""

import json
import math
from dataclasses import dataclass, field
from typing import Any

import protocol as p

EARTH_RADIUS = 6_371_000.0  # metres
# The fields of a "sample" (PROTOCOL.md section 9) the Runs page and the exports use.
SAMPLE_FIELDS = ("n", "ms", "lat", "lon", "fix", "says", "text", "reason", "cyano", "cyano_min",
                 "algae", "back", "runs", "runs_cyano", "dur")


def _point(v: Any) -> list[float] | None:
    ok = isinstance(v, list) and len(v) == 2 and all(isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x) for x in v)
    return [float(v[0]), float(v[1])] if ok else None


def distance(a: list[float], b: list[float]) -> float:
    """Great-circle distance in metres (display only: the track's length)."""
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 2 * EARTH_RADIUS * math.asin(min(1.0, math.sqrt(h)))


@dataclass
class Run:
    header: dict[str, Any] | None = None
    wp: list[list[float]] = field(default_factory=list)
    fence: list[list[float]] = field(default_factory=list)
    tel: list[dict[str, Any]] = field(default_factory=list)  # position records
    samples: list[dict[str, Any]] = field(default_factory=list)  # the boat's final answers
    events: list[dict[str, Any]] = field(default_factory=list)
    close: dict[str, Any] | None = None
    lines: int = 0  # usable lines before the close record
    bad_lines: int = 0
    other: int = 0  # per-run sensor details … (kept in the file, not drawn)

    @property
    def closed(self) -> bool:
        """The close record is there and its line count matches what was read."""
        return self.close is not None and self.close.get("lines") == self.lines + self.bad_lines

    def route(self) -> dict[str, Any] | None:
        h = self.header
        if h is None:
            return None
        return {"id": h.get("route"), "start": _point(h.get("start")), "wp": self.wp, "end": _point(h.get("end")), "fence": self.fence}

    def track(self) -> list[list[float]]:
        return [[t["lat"], t["lon"]] for t in self.tel]

    def stats(self) -> dict[str, Any]:
        track = self.track()
        start = self.header.get("ms") if self.header else (self.tel[0]["ms"] if self.tel else None)
        end = self.close.get("ms") if self.close else (self.tel[-1]["ms"] if self.tel else None)
        bats = [t["bat"] for t in self.tel if isinstance(t.get("bat"), (int, float))]
        counts: dict[str, int] = {}
        for s in self.samples:
            counts[s["says"]] = counts.get(s["says"], 0) + 1
        return {
            "start_ms": start, "end_ms": end,
            "duration_s": round((end - start) / 1000) if isinstance(start, int) and isinstance(end, int) else None,
            "distance_m": round(sum(distance(a, b) for a, b in zip(track, track[1:]))),
            "samples": len(self.samples), "by_says": counts,
            "battery": [bats[0], bats[-1]] if bats else None,
            "end_why": self.close.get("why") if self.close else None,
        }


def parse(text: str) -> Run:
    run = Run()
    for raw in text.splitlines():
        if not raw.strip():
            continue
        decoded = p.decode(raw, limit=None)
        msg = decoded.msg
        if msg is None:
            run.bad_lines += 1
            continue
        t = msg["t"]
        if t == p.RUN_CLOSE:
            run.close = msg
            continue  # not counted: the close record counts the lines before it
        run.lines += 1
        if t == p.RUN_HEADER and run.header is None:
            run.header = msg
        elif t == p.RUN_WP:
            run.wp += [q for q in (_point(x) for x in msg.get("wp") or []) if q]
        elif t == p.RUN_FENCE:
            run.fence += [q for q in (_point(x) for x in msg.get("fence") or []) if q]
        elif t == p.TEL and _point([msg.get("lat"), msg.get("lon")]):
            run.tel.append(msg)
        elif t == p.SAMPLE and isinstance(msg.get("says"), str):
            run.samples.append(msg)
        elif t == p.EVENT:
            run.events.append(msg)
        else:
            run.other += 1
    return run


def review(run: Run) -> dict[str, Any]:
    """What the Runs page shows."""
    return {
        "route": run.route(),
        "track": run.track(),
        "samples": [{k: s.get(k) for k in SAMPLE_FIELDS} for s in run.samples],
        "events": [{"ms": e.get("ms"), "what": e.get("what"), "text": e.get("text", "")} for e in run.events],
        "stats": run.stats(),
        "lines": run.lines, "bad_lines": run.bad_lines, "closed": run.closed,
    }


def complete_prefix(chunks: dict[int, str]) -> str:
    """The text of the chunks received without a gap from the first, cut at the last full line:
    what can already be reviewed of an incomplete download."""
    parts = []
    i = 0
    while i in chunks:
        parts.append(chunks[i])
        i += 1
    text = "".join(parts)
    return text[: text.rfind("\n") + 1]


def dumps(obj: Any) -> str:
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))
