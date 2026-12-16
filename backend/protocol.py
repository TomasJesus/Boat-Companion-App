"""Message names and framing of the app <-> boat protocol: v1 (docs/PROTOCOL.md).

Every protocol name lives here, so a change touches one file. Framing: one compact ASCII
JSON object per line with a type field "t". These functions work on the line without its
newline; the transports add / strip it.
"""

import hashlib
import hmac
import json
import math
import zlib
from dataclasses import dataclass
from typing import Any

PROTO = 1

# Line limits in bytes, with the newline (PROTOCOL.md section 3). Run file lines: no limit.
MAX_BOAT_LINE = 768  # boat -> app
MAX_APP_LINE = 256  # app -> boat

# The shared key (PROTOCOL.md section 4). Built in; users never see it.
KEY = "SPRO3G11D"

# ---- boat -> app message types ----
HELLO = "hello"
TEL = "tel"
ACK = "ack"
EVENT = "event"
ERROR = "error"

# Bacteria sensor (PROTOCOL.md section 9): the BacteriaSensor library's structs.
SENSOR = "sensor"    # bacteria_status_t
READING = "reading"  # bacteria_reading_t (live only)
SRUN = "srun"        # bacteria_run_t: one run of a test
SAMPLE = "sample"    # bacteria_result_t + position: the final answer of a test
CAL = "cal"          # bacteria_cal_summary_t
CALPT = "calpt"      # one calibration point

SENSOR_MESSAGES = frozenset({SENSOR, READING, SRUN, SAMPLE, CAL, CALPT})

# Runs (PROTOCOL.md section 10.4). RUNS is also the command that asks for the list.
RUNS = "runs"            # part, parts, runs: up to 4 entries per message
RUN_CHUNK = "run_chunk"  # run, i, n, d: a piece of a run file
RUN_END = "run_end"      # run, n, len, crc: the last piece was sent

# Boat settings (PROTOCOL.md 5.4): the boat code's own settings, changed with B_SET.
B_CFG = "b_cfg"  # set, min, max: objects name -> whole number
SETTINGS_MAX = 8

BOAT_MESSAGES = frozenset({HELLO, TEL, ACK, EVENT, ERROR, RUNS, RUN_CHUNK, RUN_END, B_CFG}) | SENSOR_MESSAGES

# Records only found in a run file (the boat's SD card), not on the live link.
RUN_HEADER = "run"         # first line: id, ms, clock, route, start, end, n_wp, n_fence, fw, boot
RUN_WP = "run_wp"          # i, wp: up to RUN_POINTS_PER_LINE waypoints
RUN_FENCE = "run_fence"    # i, fence: up to RUN_POINTS_PER_LINE corners
RUN_CLOSE = "run_close"    # last line: ms, why, lines (lines before this one)
RUN_POINTS_PER_LINE = 20

# ---- app -> boat commands (every command carries an integer "id") ----
# HELLO and RUNS are commands too.
AUTH = "auth"
PING = "ping"
TIME = "time"
ARM = "arm"
START = "start"
DISARM = "disarm"
ESTOP = "estop"
ROUTE_BEGIN = "route_begin"
ROUTE_CHUNK = "route_chunk"
ROUTE_END = "route_end"
RUN_GET = "run_get"
RUN_STOP = "run_stop"

S_LED = "s_led"    # led, pct
S_READ = "s_read"  # one reading
S_TEST = "s_test"  # one test
S_CAL = "s_cal"    # calibration with clean water
S_STOP = "s_stop"  # stop a test / calibration
S_SET = "s_set"    # gain (index), pct (test LED power)
S_GET = "s_get"    # sensor, every calpt, cal
B_SET = "b_set"    # name: value for one or more of the boat's settings (fields from its b_cfg)
M_TEST = "m_test"  # motor: left / right / off (a motor test while disarmed, PROTOCOL.md 5.5)

SENSOR_COMMANDS = frozenset({S_LED, S_READ, S_TEST, S_CAL, S_STOP, S_SET, S_GET})
COMMANDS = frozenset({HELLO, AUTH, PING, TIME, ARM, START, DISARM, ESTOP, ROUTE_BEGIN, ROUTE_CHUNK,
                      ROUTE_END, RUNS, RUN_GET, RUN_STOP, B_SET, M_TEST}) | SENSOR_COMMANDS

# Accepted before the session is signed in (PROTOCOL.md section 4).
UNLOCKED_COMMANDS = frozenset({HELLO, AUTH, PING, TIME, RUNS, RUN_GET, RUN_STOP, S_GET, ESTOP})

# The fields a browser may give a command besides "t" and "id" (B_SET: the names in b_cfg).
COMMAND_FIELDS: dict[str, frozenset[str]] = {
    ARM: frozenset({"no_fix_ok"}),
    S_LED: frozenset({"led", "pct"}),
    S_SET: frozenset({"gain", "pct"}),
    M_TEST: frozenset({"motor"}),
}

MOTORS = ("off", "left", "right")  # m_test values and the m_test event's text

REMEMBERED_ACKS = 8  # the boat repeats, but does not redo, the last 8 commands of a session

# ---- sensor values ----
LEDS = ("off", "blue", "amber")
GAINS = ("0.5x", "1x", "2x", "4x", "8x", "16x", "32x", "64x", "128x", "256x", "512x")  # by index
POWERS = tuple(range(10, 101, 10))  # calibrated LED power steps, percent
CHANNELS = ("F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "Clear", "NIR")
SAYS = ("cyano", "algae", "clear", "uncertain", "none")

# ---- values in "tel" ----
ARM_DISARMED = "disarmed"
ARM_ARMED = "armed"

MODE_IDLE = "idle"        # disarmed: at start-up, after disarm, after the end point
MODE_READY = "ready"      # armed, waiting for start
MODE_MISSION = "mission"  # following the route
MODE_STOPPED = "stopped"  # disarmed after E-stop, the geofence or the boat's own stop

CLOCK_GPS = "gps"
CLOCK_APP = "app"
CLOCK_BOOT = "boot"

# ---- "what" values in "event" ----
EV_ARMED = "armed"
EV_DISARMED = "disarmed"
EV_STARTED = "started"
EV_ESTOP = "estop"
EV_STOPPED = "stopped"            # the boat code stopped (text: why)
EV_FENCE = "fence"                # outside the geofence on a mission: stopped
EV_MISSION_DONE = "mission_done"  # end point reached: disarmed
EV_ROUTE_STORED = "route_stored"
EV_SD_ERROR = "sd_error"
EV_NOTE = "note"
EV_M_TEST = "m_test"              # the motor test changed (text: left / right / off)

# ---- "why" values in a refused ack / in "error" ----
WHY_UNKNOWN = "unknown"
WHY_BAD = "bad"
WHY_LOCKED = "locked"
WHY_BAD_KEY = "bad_key"
WHY_ARMED = "armed"
WHY_NOT_ARMED = "not_armed"
WHY_NO_ROUTE = "no_route"
WHY_NO_SD = "no_sd"
WHY_NO_FIX = "no_fix"
WHY_OUTSIDE_FENCE = "outside_fence"
WHY_TOO_BIG = "too_big"
WHY_INCOMPLETE = "incomplete"
WHY_CHECKSUM = "checksum"
WHY_NO_RUN = "no_run"
WHY_RECORDING = "recording"
WHY_BUSY = "busy"
WHY_NO_SENSOR = "no_sensor"

WHY_BAD_JSON = "bad_json"
WHY_NO_TYPE = "no_type"
WHY_NO_ID = "no_id"
WHY_TOO_LONG = "too_long"

# ---- chunking ----
ROUTE_PIECE = 160  # bytes of route text per route_chunk
RUN_PIECE = 300  # bytes of a run file per run_chunk
RUNS_PER_MESSAGE = 4
RUNS_LISTED = 12
MAX_ID = 2_147_483_647  # command ids: 1 … MAX_ID
MAX_ROUTE_ID = 16  # characters


class ProtocolError(ValueError):
    """A message that cannot be sent (no type, too long, not JSON-able)."""


def encode(msg: dict[str, Any], limit: int | None = MAX_APP_LINE) -> str:
    """Turn a message into one compact ASCII JSON line (without the newline).

    `limit`: the line limit in bytes with the newline (MAX_APP_LINE for commands, the boat
    side uses MAX_BOAT_LINE, None for run file lines).
    """
    if not isinstance(msg.get("t"), str):
        raise ProtocolError(f"message without a string 't': {msg!r}")
    try:
        line = json.dumps(msg, separators=(",", ":"), ensure_ascii=True, allow_nan=False)
    except (TypeError, ValueError) as e:
        raise ProtocolError(f"message cannot be encoded: {e}") from e
    if limit is not None and len(line) + 1 > limit:
        raise ProtocolError(f"message longer than {limit} bytes")
    return line


@dataclass(frozen=True)
class Decoded:
    """Result of decoding one received line: either a message or the reason it is unusable."""

    msg: dict[str, Any] | None
    problem: str | None  # None, WHY_BAD_JSON, WHY_NO_TYPE or WHY_TOO_LONG


def decode(line: str, limit: int | None = MAX_BOAT_LINE) -> Decoded:
    """Decode one received line (without its newline). Never raises.

    `limit`: MAX_BOAT_LINE for what the app receives, MAX_APP_LINE on the boat side, None for
    run file lines.
    """
    if limit is not None and len(line.encode("utf-8", errors="replace")) + 1 > limit:
        return Decoded(None, WHY_TOO_LONG)
    try:
        msg = json.loads(line)
    except ValueError:
        return Decoded(None, WHY_BAD_JSON)
    if not isinstance(msg, dict) or not isinstance(msg.get("t"), str):
        return Decoded(None, WHY_NO_TYPE)
    return Decoded(msg, None)


def command_id(msg: dict[str, Any]) -> int | None:
    """The command id if it is an integer 1 … MAX_ID, else None (bool is not an id)."""
    v = msg.get("id")
    if isinstance(v, int) and not isinstance(v, bool) and 0 < v <= MAX_ID:
        return v
    return None


def auth_mac(nonce: str, key: str = KEY) -> str:
    """The answer to the boat's challenge: HMAC-SHA256(key, nonce), first 16 hex digits."""
    return hmac.new(key.encode("ascii"), nonce.encode("ascii"), hashlib.sha256).hexdigest()[:16]


# ---- route text, chunks and checksum (PROTOCOL.md section 8) ----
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

    Only structure. Geometry (inside the geofence, legs ...) is checked by the route editor
    in the frontend and again by the boat. There is no size limit (PROTOCOL.md section 8).
    """
    if not isinstance(route, dict):
        return "a route must be an object"
    for key in ("start", "end"):
        if not _is_point(route.get(key)):
            return f"'{key}' must be a [lat, lon] point"
    wp = route.get("wp")
    if not isinstance(wp, list) or not all(_is_point(x) for x in wp):
        return "'wp' must be a list of [lat, lon] points"
    fence = route.get("fence")
    if not isinstance(fence, list) or len(fence) < 3 or not all(_is_point(x) for x in fence):
        return "'fence' must be a list of at least 3 [lat, lon] corners"
    return None


def route_text(route: dict[str, Any]) -> str:
    """The route as compact JSON with exactly 6 decimals (about 0.1 m)."""

    def pt(point: Any) -> str:
        return f"[{float(point[0]):.6f},{float(point[1]):.6f}]"

    return (f'{{"start":{pt(route["start"])},"wp":[{",".join(pt(x) for x in route["wp"])}],'
            f'"end":{pt(route["end"])},"fence":[{",".join(pt(x) for x in route["fence"])}]}}')


def parse_route_text(text: str) -> dict[str, Any] | None:
    """The receiving side: route text back to a route, or None if it is unusable."""
    try:
        route = json.loads(text)
    except ValueError:
        return None
    return route if route_problem(route) is None else None


def crc32_hex(text: str) -> str:
    """CRC-32 (the zlib / Ethernet one) of the text's bytes, as 8 lowercase hex digits."""
    return f"{zlib.crc32(text.encode('utf-8')) & 0xFFFFFFFF:08x}"


def route_id(text: str) -> str:
    """A short id for a route: "r" + its CRC, so the same route always gets the same id."""
    return "r" + crc32_hex(text)


def split_chunks(text: str, size: int = ROUTE_PIECE) -> list[str]:
    """Pieces of `size` characters (ASCII: bytes). An empty text gives no pieces."""
    return [text[i : i + size] for i in range(0, len(text), size)]


def piece_count(length: int, size: int) -> int:
    return -(-length // size)
