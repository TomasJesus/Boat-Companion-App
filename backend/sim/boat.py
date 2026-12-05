"""The simulated boat.

Lines in, lines out (TEMPORARY protocol "temp-1"), like the real boat over Bluetooth.
Imitates behaviour (states, refusals, timing) with canned data; no real navigation (straight
lines) and no bacteria detection.

Behaviour (docs/PROTOCOL.md section 4):
- boots disarmed and idle, never moves while disarmed;
- `arm` needs a stored route; `start` needs armed; a route can only be replaced when disarmed;
- drives start -> waypoints -> end, then disarms itself (`mission_done`);
- leaves the geofence -> stops and disarms (`fence`); that reaction is a guess at what the
  real boat will do, which is the boat's own decision;
- `estop` always works, from any state, and is idempotent;
- keeps going when the link drops (the link decides what arrives, not the boat);
- a command re-sent with the same id is answered again but not done twice;
- the bacteria sensor (sim/sensor.py): sensor commands are refused on a mission, when the
  boat takes a sample on its own every SAMPLE_EVERY_S; starting a mission stops a bench test,
  an E-stop stops any sensor work;
- the SD card (sim/runs.py): every mission is recorded from start until the boat stops, also
  out of range; `runs` lists the runs, `run_get` sends one in chunks (paced, lost when the
  link drops, like a radio).

Simulator-only conveniences (a real boat does not do these):
- when a route is stored while the boat is not on a mission, the boat is put at the route's
  start point, as if the crew carried it there;
- `time_factor` makes simulated time run faster than real time (also changed live from the
  app). Telemetry `spd` is the speed in real time (cruise × factor), what you see on the map.
"""

import asyncio
import time
from collections import OrderedDict, deque
from collections.abc import Callable
from typing import Any

import protocol as p
from sim import geo
from sim.runs import KEEP_RUNS, SimRun, run_id
from sim.sensor import SimSensor

FIRMWARE = "sim-2"
BOARD = "sim"

# Where the simulated boat floats at boot: near SDU Sønderborg. Any point works for the sim.
DEFAULT_POSITION = (54.9110, 9.7850)

CRUISE_SPEED = 1.5  # m/s
ARRIVED_WITHIN = 1.0  # metres: a waypoint counts as reached
BATTERY_DRAIN_IDLE = 0.002  # percent per second
BATTERY_DRAIN_MISSION = 0.02  # percent per second

CHUNKS_PER_TICK = 100  # run download: ~20 kB per second, about what BLE manages
STEP_S = 1.0  # simulated seconds per movement step (and per position record on the SD card)
RECORDED = frozenset({p.EVENT}) | p.SENSOR_MESSAGES  # what goes on the SD card besides positions
STOP_EVENTS = frozenset({p.EV_MISSION_DONE, p.EV_ESTOP, p.EV_FENCE, p.EV_DISARMED})

SAMPLE_EVERY_S = 30.0  # on a mission the boat takes a sample this often (simulated seconds)

# How many answered command ids to remember, so a re-sent command is answered again but not
# done twice. More than a whole route upload; old ids are forgotten.
REMEMBERED_IDS = 128

# What a command handler returns: None (accepted) or the "why" of a refusal, plus the events
# (what, text) to send after the ack.
CommandResult = tuple[str | None, list[tuple[str, str]]]


class SimBoat:
    def __init__(
        self,
        *,
        name: str = "sim-boat",
        position: tuple[float, float] = DEFAULT_POSITION,
        clock: Callable[[], float] = time.time,
        time_factor: float = 1.0,
        cruise_speed: float = CRUISE_SPEED,
    ) -> None:
        self.name = name
        self.time_factor = time_factor
        self.cruise_speed = cruise_speed
        self._clock = clock
        # Called with every line the boat sends (set by the link). The boat sends whether or
        # not anyone is listening, like a real radio: the link decides what arrives.
        self.on_line: Callable[[str], None] | None = None

        # Boat state, as a real boat would boot: disarmed, idle, no route.
        self.arm = p.ARM_DISARMED
        self.mode = p.MODE_IDLE
        self.lat, self.lon = position
        self.heading = 0.0  # degrees, 0 = north
        self.speed = 0.0  # m/s
        self.battery = 100.0  # percent
        self.route: dict[str, Any] | None = None
        self.route_id: str | None = None
        self.next_wp = -1  # index into waypoints + [end]; -1 when not on a mission

        self.sensor = SimSensor(self._send, lambda: (self.lat, self.lon), self._ms)
        self._since_sample = 0.0
        self._held: list[dict[str, Any]] | None = None  # messages a command caused, sent after its ack
        self.runs: list[SimRun] = []  # the SD card, oldest first
        self._run: SimRun | None = None  # being recorded
        self._outbox: deque[dict[str, Any]] = deque()  # run chunks waiting to go out

        self._upload: dict[str, Any] | None = None  # a route upload in progress
        self._answered: OrderedDict[int, dict[str, Any]] = OrderedDict()

    # ---- link side ----

    def link_up(self) -> None:
        """The app has connected: introduce ourselves (and the sensor)."""
        self._send(self._hello())
        self.sensor.hello()

    def link_down(self) -> None:
        """The app is gone. The boat carries on with whatever it was doing (a download stops)."""
        self._outbox.clear()

    def receive_line(self, line: str) -> None:
        """One line from the app (without its newline). Bad lines get an `error` answer."""
        decoded = p.decode(line)
        if decoded.msg is None:
            self._send({"t": p.ERROR, "why": decoded.problem, "text": line[:80]})
            return
        self._handle(decoded.msg)

    # ---- time ----

    def tick(self, dt: float = 1.0) -> None:
        """`dt` seconds of real time have passed: move, then send telemetry."""
        self._advance(dt * self.time_factor)
        self._send(self.telemetry())
        for _ in range(min(CHUNKS_PER_TICK, len(self._outbox))):
            self._send(self._outbox.popleft())

    async def run(self, period: float = 1.0) -> None:
        """Run the boat until cancelled: one tick per period."""
        while True:
            self.tick(period)
            await asyncio.sleep(period)

    def _advance(self, seconds: float) -> None:
        # In steps, so samples happen where the boat is and the SD card gets a position per step.
        while seconds > 1e-9:
            step = min(STEP_S, seconds)
            seconds -= step
            self._move(step)
            self.sensor.advance(step)
            if self.mode == p.MODE_MISSION:
                self._since_sample += step
                if self._since_sample >= SAMPLE_EVERY_S and self.sensor.sample():
                    self._since_sample = 0.0
            if self._run is not None:
                self._run.add(self.telemetry(real_time=False))

    def _move(self, seconds: float) -> None:
        on_mission = self.mode == p.MODE_MISSION
        drain = BATTERY_DRAIN_MISSION if on_mission else BATTERY_DRAIN_IDLE
        self.battery = max(0.0, self.battery - drain * seconds)
        if not on_mission or self.route is None:
            self.speed = 0.0
            return

        targets = [*self.route["wp"], self.route["end"]]
        budget = self.cruise_speed * seconds
        self.speed = self.cruise_speed
        while budget > 0:
            here = (self.lat, self.lon)
            target = targets[self.next_wp]
            step = min(budget, geo.distance(here, target))
            if geo.distance(here, target) > ARRIVED_WITHIN:
                self.heading = geo.bearing(here, target)
            (self.lat, self.lon), arrived = geo.move_towards(here, target, step)
            budget -= step
            if not geo.inside((self.lat, self.lon), self.route["fence"]):
                self._stop(p.MODE_STOPPED)
                self._event(p.EV_FENCE, "left the geofence: stopped")
                return
            if arrived or geo.distance((self.lat, self.lon), target) <= ARRIVED_WITHIN:
                self.next_wp += 1
                if self.next_wp == len(targets):
                    self._stop(p.MODE_IDLE)
                    self._event(p.EV_MISSION_DONE, "reached the end point and disarmed")
                    return
            if step == 0:
                break

    # ---- messages ----

    def telemetry(self, real_time: bool = True) -> dict[str, Any]:
        """`real_time`: speed in m per real second (the live link, matches the map); the SD
        card records the boat's own speed."""
        return {
            "t": p.TEL,
            "ms": self._ms(),
            "arm": self.arm,
            "mode": self.mode,
            "lat": round(self.lat, 6),
            "lon": round(self.lon, 6),
            "fix": True,
            "hdg": round(self.heading) % 360,
            "spd": round(self.speed * (self.time_factor if real_time else 1), 2),
            "bat": round(self.battery),
            "route": self.route_id,
            "wp": self.next_wp,
        }

    def _hello(self) -> dict[str, Any]:
        return {"t": p.HELLO, "proto": p.PROTO, "fw": FIRMWARE, "board": BOARD, "boat": self.name}

    def _handle(self, msg: dict[str, Any]) -> None:
        cmd = msg["t"]
        cmd_id = p.command_id(msg)
        if cmd_id is None:
            self._send({"t": p.ACK, "id": None, "cmd": cmd, "ok": False, "why": p.WHY_BAD})
            return

        # A re-sent command (same id): answer again, but do not do it twice.
        if cmd_id in self._answered:
            self._send(self._answered[cmd_id])
            return

        handler = {
            p.HELLO: self._cmd_hello,
            p.PING: self._cmd_ping,
            p.ARM: self._cmd_arm,
            p.START: self._cmd_start,
            p.DISARM: self._cmd_disarm,
            p.ESTOP: self._cmd_estop,
            p.ROUTE_BEGIN: self._cmd_route_begin,
            p.ROUTE_CHUNK: self._cmd_route_chunk,
            p.ROUTE_END: self._cmd_route_end,
            p.RUNS: self._cmd_runs,
            p.RUN_GET: self._cmd_run_get,
        }.get(cmd)
        self._held = []
        try:
            if cmd in p.SENSOR_COMMANDS:
                why, events = self._cmd_sensor(cmd, msg)
            else:
                why, events = handler(msg) if handler else (p.WHY_UNKNOWN, [])
        finally:
            held, self._held = self._held, None

        ack: dict[str, Any] = {"t": p.ACK, "id": cmd_id, "cmd": cmd, "ok": why is None}
        if why is not None:
            ack["why"] = why
        self._remember(cmd_id, ack)
        self._send(ack)
        for m in held:
            self._send(m)
        for what, text in events:
            self._event(what, text)

    def _cmd_hello(self, _msg: dict[str, Any]) -> CommandResult:
        self._send(self._hello())
        return None, []

    def _cmd_ping(self, _msg: dict[str, Any]) -> CommandResult:
        return None, []

    def _cmd_arm(self, _msg: dict[str, Any]) -> CommandResult:
        if self.arm == p.ARM_ARMED:
            return None, []  # already armed: nothing to do
        if self.route is None:
            return p.WHY_NO_ROUTE, []
        self.arm = p.ARM_ARMED
        self.mode = p.MODE_READY
        return None, [(p.EV_ARMED, "")]

    def _cmd_start(self, _msg: dict[str, Any]) -> CommandResult:
        if self.arm != p.ARM_ARMED:
            return p.WHY_NOT_ARMED, []
        if self.mode == p.MODE_MISSION:
            return None, []  # already running
        self.sensor.abort()  # the boat's own sampling takes over
        if self.route is not None:
            ms = self._ms()
            self._run = SimRun(run_id(ms, {r.id for r in self.runs}), ms, self.route_id, self.route)
            self.runs = [*self.runs, self._run][-KEEP_RUNS:]
            self._run.add(self.telemetry(real_time=False))  # where the mission starts
        self.mode = p.MODE_MISSION
        self.next_wp = 0
        self._since_sample = 0.0
        return None, [(p.EV_STARTED, f"route {self.route_id}")]

    def _cmd_disarm(self, _msg: dict[str, Any]) -> CommandResult:
        if self.arm == p.ARM_DISARMED:
            return None, []
        was_on_mission = self.mode == p.MODE_MISSION
        self._stop(p.MODE_IDLE)
        return None, [(p.EV_DISARMED, "mission abandoned" if was_on_mission else "")]

    def _cmd_estop(self, _msg: dict[str, Any]) -> CommandResult:
        if self.mode == p.MODE_STOPPED and self.arm == p.ARM_DISARMED:
            return None, []  # already stopped: idempotent
        self._stop(p.MODE_STOPPED)
        self.sensor.abort()
        return None, [(p.EV_ESTOP, "")]

    def _cmd_runs(self, _msg: dict[str, Any]) -> CommandResult:
        newest = [r.info() for r in reversed(self.runs[-p.MAX_RUNS_LISTED:])]
        self._send({"t": p.RUNS, "runs": newest})
        return None, []

    def _cmd_run_get(self, msg: dict[str, Any]) -> CommandResult:
        run = next((r for r in self.runs if r.id == msg.get("run")), None)
        if run is None:
            return p.WHY_NO_RUN, []
        if not run.done:
            return p.WHY_ON_MISSION, []  # still being recorded
        text = run.text()
        pieces = p.split_chunks(text)
        start = msg.get("from", 0)
        if not (isinstance(start, int) and not isinstance(start, bool) and 0 <= start <= len(pieces)):
            return p.WHY_BAD, []
        # A new request replaces one that is still going out.
        self._outbox = deque({"t": p.RUN_CHUNK, "run": run.id, "i": i, "n": len(pieces), "d": pieces[i]}
                             for i in range(start, len(pieces)))
        self._outbox.append({"t": p.RUN_END, "run": run.id, "n": len(pieces),
                             "len": len(text.encode("utf-8")), "crc": p.crc32_hex(text)})
        return None, []

    def _cmd_sensor(self, cmd: str, msg: dict[str, Any]) -> CommandResult:
        why = self.sensor.command(cmd, msg, on_mission=self.mode == p.MODE_MISSION, armed=self.arm == p.ARM_ARMED)
        return why, []

    def _cmd_route_begin(self, msg: dict[str, Any]) -> CommandResult:
        if self.arm == p.ARM_ARMED:
            return p.WHY_ARMED, []
        route_name, n, length, crc = msg.get("route"), msg.get("n"), msg.get("len"), msg.get("crc")
        if not (
            isinstance(route_name, str) and 0 < len(route_name) <= p.MAX_ROUTE_ID
            and isinstance(n, int) and not isinstance(n, bool) and 1 <= n <= p.MAX_CHUNKS
            and isinstance(length, int) and not isinstance(length, bool)
            and 0 < length <= n * p.CHUNK_SIZE
            and isinstance(crc, str) and len(crc) == 8
            and all(c in "0123456789abcdef" for c in crc)
        ):
            return p.WHY_BAD, []
        # A new upload replaces one in progress; the stored route is untouched until route_end.
        self._upload = {"route": route_name, "n": n, "len": length, "crc": crc, "pieces": {}}
        return None, []

    def _cmd_route_chunk(self, msg: dict[str, Any]) -> CommandResult:
        up = self._upload
        i, d = msg.get("i"), msg.get("d")
        if up is None or not isinstance(d, str) or len(d) > p.CHUNK_SIZE:
            return p.WHY_BAD, []
        if not (isinstance(i, int) and not isinstance(i, bool) and 0 <= i < up["n"]):
            return p.WHY_BAD, []
        up["pieces"][i] = d
        return None, []

    def _cmd_route_end(self, _msg: dict[str, Any]) -> CommandResult:
        up, self._upload = self._upload, None  # one way or another, this upload is over
        if up is None:
            return p.WHY_BAD, []
        if self.arm == p.ARM_ARMED:
            return p.WHY_ARMED, []
        if len(up["pieces"]) != up["n"]:
            return p.WHY_INCOMPLETE, []
        text = "".join(up["pieces"][i] for i in range(up["n"]))
        if len(text.encode("utf-8")) != up["len"] or p.crc32_hex(text) != up["crc"]:
            return p.WHY_CHECKSUM, []
        route = p.parse_route_text(text)
        if route is None:
            return p.WHY_BAD, []
        # The boat's own check: every point of the route inside the geofence.
        points = [route["start"], *route["wp"], route["end"]]
        if not all(geo.inside(pt, route["fence"]) for pt in points):
            return p.WHY_BAD, []

        self.route = route
        self.route_id = up["route"]
        self.next_wp = -1
        if self.mode != p.MODE_MISSION:  # sim only: the crew puts the boat at the start
            self.lat, self.lon = route["start"]
            self.heading = geo.bearing(route["start"], route["wp"][0])
        return None, [(p.EV_ROUTE_STORED, f"route {self.route_id}, {len(route['wp'])} waypoints")]

    # ---- helpers ----

    def _stop(self, mode: str) -> None:
        self.arm = p.ARM_DISARMED
        self.mode = mode
        self.speed = 0.0
        self.next_wp = -1

    def _event(self, what: str, text: str = "") -> None:
        msg: dict[str, Any] = {"t": p.EVENT, "ms": self._ms(), "what": what}
        if text:
            msg["text"] = text
        self._send(msg)
        if self._run is not None and what in STOP_EVENTS:
            self._run.add(self.telemetry(real_time=False))  # where it stopped
            self._run.close(msg["ms"], what)
            self._run = None

    def _remember(self, cmd_id: int, ack: dict[str, Any]) -> None:
        self._answered[cmd_id] = ack
        while len(self._answered) > REMEMBERED_IDS:
            self._answered.popitem(last=False)

    def _ms(self) -> int:
        return int(self._clock() * 1000)

    def _send(self, msg: dict[str, Any]) -> None:
        if self._run is not None and msg["t"] in RECORDED:
            self._run.add(msg)  # the SD card gets it whether or not the radio does
        if self._held is not None:
            self._held.append(msg)
            return
        if self.on_line is not None:
            self.on_line(p.encode(msg))
