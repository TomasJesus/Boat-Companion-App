"""Message names and framing of the app <-> boat protocol.

TEMPORARY protocol "temp-1" (docs/PROTOCOL.md), simulator only, replaced in M9. Every
protocol name lives here, so that change touches one file.

Framing: one compact JSON object per line with a type field "t". These functions work on
the line without its newline; the transports add / strip it.
"""

import json
import math
import zlib
from dataclasses import dataclass
from typing import Any

PROTO = "temp-1"

# A line is at most this many bytes, including the newline (same as the sensor bench).
MAX_LINE = 1536

# ---- boat -> app message types ----
HELLO = "hello"
TEL = "tel"
ACK = "ack"
EVENT = "event"
ERROR = "error"

# Sensor messages (Sensor page, M6): the shapes of the sensor bench protocol (version 6).
SENSOR = "sensor"    # sensor state (the bench's "state")
READING = "reading"  # one set of the 10 AS7341 channel counts
TEST = "test"        # one test sequence (dark, blue, dark, amber)
DETECT = "detect"    # the boat's detection decision for a test
CALPT = "calpt"      # one calibrated setting (LED, gain, duty)
CAL = "cal"          # calibration summary

SENSOR_MESSAGES = frozenset({SENSOR, READING, TEST, DETECT, CALPT, CAL})

# Run download (Runs page, M7). RUNS is also the command that asks for the list.
RUNS = "runs"            # the runs stored on the boat
RUN_CHUNK = "run_chunk"  # run, i, n, d: a piece of a run file
RUN_END = "run_end"      # run, n, len, crc: the last piece was sent

BOAT_MESSAGES = frozenset({HELLO, TEL, ACK, EVENT, ERROR, RUNS, RUN_CHUNK, RUN_END}) | SENSOR_MESSAGES

# Records only found in a run file (the boat's SD card), not on the live link.
RUN_HEADER = "run"         # first line: id, ms, route id, start, end, fence
RUN_WP = "run_wp"          # the route's waypoints, up to RUN_WP_PER_LINE per line
RUN_CLOSE = "run_close"    # last line: ms, why, lines (lines before this one)
RUN_WP_PER_LINE = 30

# ---- app -> boat commands (every command carries an integer "id") ----
PING = "ping"
ARM = "arm"
START = "start"
DISARM = "disarm"
ESTOP = "estop"
ROUTE_BEGIN = "route_begin"
ROUTE_CHUNK = "route_chunk"
ROUTE_END = "route_end"
# HELLO is also a command: the boat answers with its hello message.

# Sensor commands. The boat refuses them when they are not safe (e.g. on a mission).
S_LED = "s_led"      # led: off | blue | amber
S_READ = "s_read"    # one reading with the current LED
S_TEST = "s_test"    # one test (+ the confirmation sweep if the boat wants one)
S_CAL = "s_cal"      # calibrate with clean water
S_ABORT = "s_abort"  # stop a running test / calibration
S_SET = "s_set"      # gain, duty_blue, duty_amber (any of them)
S_GET = "s_get"      # send the sensor state and the stored calibration again

SENSOR_COMMANDS = frozenset({S_LED, S_READ, S_TEST, S_CAL, S_ABORT, S_SET, S_GET})
RUN_GET = "run_get"  # run, optional from: send a run file in chunks (RUNS asks for the list)
COMMANDS = frozenset({HELLO, PING, ARM, START, DISARM, ESTOP, ROUTE_BEGIN, ROUTE_CHUNK, ROUTE_END, RUNS, RUN_GET}) | SENSOR_COMMANDS

# The fields each command may carry besides "t" and "id".
COMMAND_FIELDS: dict[str, frozenset[str]] = {
    S_LED: frozenset({"led"}),
    S_SET: frozenset({"gain", "duty_blue", "duty_amber"}),
}

# ---- sensor values ----
LEDS = ("off", "blue", "amber")
GAINS = ("0.5x", "1x", "2x", "4x", "8x", "16x", "32x", "64x", "128x", "256x", "512x")
CAL_DUTIES = tuple(range(10, 101, 10))  # the calibration grid's duty steps, percent
CHANNELS = ("F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "CLEAR", "NIR")

# ---- values in "tel" ----
ARM_DISARMED = "disarmed"
ARM_ARMED = "armed"

MODE_IDLE = "idle"        # disarmed: at boot, after disarm, after the mission is done
MODE_READY = "ready"      # armed, waiting for start
MODE_MISSION = "mission"  # driving the route
MODE_STOPPED = "stopped"  # disarmed after an E-stop or the boat's own stop

# ---- "what" values in "event" ----
EV_ARMED = "armed"
EV_DISARMED = "disarmed"
EV_STARTED = "started"
EV_ESTOP = "estop"
EV_MISSION_DONE = "mission_done"  # reached the end point and disarmed itself
EV_FENCE = "fence"  # geofence breach; what the boat does is its own decision
EV_ROUTE_STORED = "route_stored"

# ---- "why" values in a refused ack / in "error" ----
WHY_UNKNOWN = "unknown"
WHY_BAD = "bad"
WHY_ARMED = "armed"
WHY_NOT_ARMED = "not_armed"
WHY_NO_ROUTE = "no_route"
WHY_INCOMPLETE = "incomplete"
WHY_CHECKSUM = "checksum"
WHY_ON_MISSION = "on_mission"
WHY_BUSY = "busy"
WHY_NO_SENSOR = "no_sensor"
WHY_NO_RUN = "no_run"
WHY_BAD_JSON = "bad_json"
WHY_NO_TYPE = "no_type"
WHY_TOO_LONG = "too_long"

# ---- route upload ----
MAX_WAYPOINTS = 100
MAX_FENCE_CORNERS = 30
CHUNK_SIZE = 200  # characters of route text per route_chunk
MAX_CHUNKS = 64
MAX_ROUTE_ID = 16  # characters

# ---- run download ----
MAX_RUNS_LISTED = 10  # newest runs in a "runs" message


class ProtocolError(ValueError):
    """A message that cannot be sent (no type, too long, not JSON-able)."""


def encode(msg: dict[str, Any]) -> str:
    """Turn a message into one compact JSON line (without the newline)."""
    if not isinstance(msg.get("t"), str):
        raise ProtocolError(f"message without a string 't': {msg!r}")
    try:
        line = json.dumps(msg, separators=(",", ":"), ensure_ascii=False, allow_nan=False)
    except (TypeError, ValueError) as e:
        raise ProtocolError(f"message cannot be encoded: {e}") from e
    if len(line.encode("utf-8")) + 1 > MAX_LINE:
        raise ProtocolError(f"message longer than {MAX_LINE} bytes")
    return line


@dataclass(frozen=True)
class Decoded:
    """Result of decoding one received line: either a message or the reason it is unusable."""

    msg: dict[str, Any] | None
    problem: str | None  # None, WHY_BAD_JSON, WHY_NO_TYPE or WHY_TOO_LONG


def decode(line: str) -> Decoded:
    """Decode one received line (without its newline). Never raises."""
    if len(line.encode("utf-8", errors="replace")) + 1 > MAX_LINE:
        return Decoded(None, WHY_TOO_LONG)
    try:
        msg = json.loads(line)
    except ValueError:
        return Decoded(None, WHY_BAD_JSON)
    if not isinstance(msg, dict) or not isinstance(msg.get("t"), str):
        return Decoded(None, WHY_NO_TYPE)
    return Decoded(msg, None)


def command_id(msg: dict[str, Any]) -> int | None:
    """The command id if it is a positive integer, else None (bool is not an id)."""
    return _positive_int(msg.get("id"))


def _positive_int(value: Any) -> int | None:
    if isinstance(value, int) and not isinstance(value, bool) and value > 0:
        return value
    return None


# ---- route text, chunks and checksum ----
#
# A route is a dict {"start": [lat, lon], "wp": [[lat, lon], ...], "end": [lat, lon],
# "fence": [[lat, lon], ...]}. It travels as compact JSON text, cut into pieces.


def _is_point(value: Any) -> bool:
    return (
        isinstance(value, (list, tuple))
        and len(value) == 2
        and all(isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) for v in value)
        and -90 <= value[0] <= 90
        and -180 <= value[1] <= 180
    )


def route_problem(route: Any) -> str | None:
    """What is wrong with the *shape* of a route (None when it is usable).

    Only structure and protocol limits. The geometry checks (inside the geofence, legs not
    crossing it ...) are the route editor's job in the frontend, and the boat's own decision.
    """
    if not isinstance(route, dict):
        return "a route must be an object"
    for key in ("start", "end"):
        if not _is_point(route.get(key)):
            return f"'{key}' must be a [lat, lon] point"
    wp = route.get("wp")
    if not isinstance(wp, list) or not wp or not all(_is_point(x) for x in wp):
        return "'wp' must be a list of at least one [lat, lon] point"
    if len(wp) > MAX_WAYPOINTS:
        return f"at most {MAX_WAYPOINTS} waypoints"
    fence = route.get("fence")
    if not isinstance(fence, list) or len(fence) < 3 or not all(_is_point(x) for x in fence):
        return "'fence' must be a list of at least 3 [lat, lon] corners"
    if len(fence) > MAX_FENCE_CORNERS:
        return f"at most {MAX_FENCE_CORNERS} geofence corners"
    return None


def route_text(route: dict[str, Any]) -> str:
    """The route as compact JSON with 6 decimals (about 0.1 m)."""

    def pt(point: Any) -> list[float]:
        return [round(float(point[0]), 6), round(float(point[1]), 6)]

    compact = {
        "start": pt(route["start"]),
        "wp": [pt(x) for x in route["wp"]],
        "end": pt(route["end"]),
        "fence": [pt(x) for x in route["fence"]],
    }
    return json.dumps(compact, separators=(",", ":"))


def parse_route_text(text: str) -> dict[str, Any] | None:
    """The receiving side: route text back to a route, or None if it is unusable."""
    try:
        route = json.loads(text)
    except ValueError:
        return None
    return route if route_problem(route) is None else None


def crc32_hex(text: str) -> str:
    """CRC-32 (the zlib / Ethernet one) of the UTF-8 text, as 8 lowercase hex digits."""
    return f"{zlib.crc32(text.encode('utf-8')) & 0xFFFFFFFF:08x}"


def route_id(text: str) -> str:
    """A short id for a route: the same route always gets the same id."""
    return "r" + crc32_hex(text)


def split_chunks(text: str, size: int = CHUNK_SIZE) -> list[str]:
    return [text[i : i + size] for i in range(0, len(text), size)] or [""]
