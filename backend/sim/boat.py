"""The simulated boat: what BoatLink + the boat code will do, for protocol v1 (docs/PROTOCOL.md).

Lines in, lines out, like the real boat over Bluetooth. Imitates behaviour (sessions, the key,
modes, refusals, timing) with canned data; no real navigation (straight lines) and no
bacteria detection.

Behaviour (PROTOCOL.md sections 4–10):
- a session starts with the app's `hello` (new challenge); until `auth` answers it, only the
  unlocked commands work. E-stop always works;
- boots idle / disarmed, never moves unless on a mission;
- `arm` needs a route, the SD card, the sensor not busy and a GPS fix inside the geofence
  (`no_fix_ok` skips the fix); `start` needs ready + SD; a route only while disarmed;
- drives start -> waypoints -> end, then disarms itself (`mission_done`); stops on leaving the
  geofence (`fence`); keeps going when the link drops;
- a command re-sent with the same id and type is answered again but not done twice (the last
  8 of the session);
- telemetry every tick (0.5 s) and at once after a mode change.

What the simulated *boat code* decides (the real boat code may decide differently):
- GPS lost on a mission: it stops (`stopped`, "no GPS");
- SD card fails on a mission: it heads straight for the end point (with a `note`);
- it takes a sample every `smp_m` metres on a mission and stands still while measuring;
- its settings (PROTOCOL.md 5.4, `b_set` / `b_cfg`): `smp_m` only (no motors to set).

Simulator-only conveniences (a real boat does not do these):
- when a route is stored while not on a mission, the boat is put at the route's start point;
- `time_factor` makes simulated time run faster. Telemetry `spd` is the speed in real time
  (cruise × factor), what you see on the map;
- `set_gps` / `set_sd` take the GPS fix / the SD card away (to test refusals).
"""

import asyncio
import random
import time
from collections import OrderedDict, deque
from collections.abc import Callable
from typing import Any

import protocol as p
from sim import geo
from sim.runs import KEEP_RUNS, SimRun, run_id
from sim.sensor import SimSensor

FIRMWARE = "sim-3"
BOARD = "sim"

# Where the simulated boat floats at boot: near SDU Sønderborg. Any point works for the sim.
DEFAULT_POSITION = (54.9110, 9.7850)

CRUISE_SPEED = 1.5  # m/s
ARRIVED_WITHIN = 1.0  # metres: a waypoint counts as reached
BATTERY_DRAIN_IDLE = 0.002  # percent per second
BATTERY_DRAIN_MISSION = 0.02  # percent per second

TICK_S = 0.5  # telemetry period (real seconds)
CHUNKS_PER_TICK = 30  # run download: ~18 kB per second, about what BLE manages
STEP_S = 0.5  # simulated seconds per movement step (and per tel on the SD card)
RECORDED = frozenset({p.EVENT, p.SRUN, p.SAMPLE})  # on the SD card besides telemetry
STOP_EVENTS = frozenset({p.EV_MISSION_DONE, p.EV_ESTOP, p.EV_FENCE, p.EV_DISARMED, p.EV_STOPPED})
ROUTE_MEMORY = 400_000  # bytes the simulated board has for a route (else too_big)

SAMPLE_EVERY_M = 45  # default sample spacing on a mission (metres; ~30 s at cruise speed)
SETTINGS_RANGE = {"smp_m": (1, 1000)}  # the simulated boat code's settings: min, max
MOTOR_TEST_S = 20.0  # a motor test ends this long after the last m_test (real seconds)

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
        key: str = p.KEY,
        rng: random.Random | None = None,
    ) -> None:
        self.name = name
        self.time_factor = time_factor
        self.cruise_speed = cruise_speed
        self.key = key
        self._clock = clock
        self._rng = rng or random.Random()
        # Called with every line the boat sends (set by the link). The boat sends whether or
        # not anyone is listening, like a real radio: the link decides what arrives.
        self.on_line: Callable[[str], None] | None = None

        # Boat state, as a real boat starts up: disarmed, idle, no route.
        self.boot = self._rng.randint(1, 65535)
        self._boot_s = clock()
        self.clock_kind = p.CLOCK_BOOT
        self.arm = p.ARM_DISARMED
        self.mode = p.MODE_IDLE
        self.lat, self.lon = position
        self.gps = True  # the GPS has a fix
        self.sd_ok = True
        self.heading = 0.0  # degrees, 0 = north
        self.speed = 0.0  # m/s
        self.battery = 100.0  # percent
        self.route: dict[str, Any] | None = None
        self.route_id: str | None = None
        self.next_wp = -1  # index into waypoints + [end]; -1 when not on a mission
        self.smp = 0  # samples since the last start
        self._update_clock()

        self.sensor = SimSensor(self._send, lambda: (self.lat, self.lon, self.gps), self._ms, self._rng)
        self._since_sample = 0.0  # metres driven since the last sample
        self.settings: dict[str, int] = {"smp_m": SAMPLE_EVERY_M}
        self.motor_test = "off"  # left / right / off (PROTOCOL.md 5.5); the sim has no motors
        self._motor_test_at = 0.0  # real time of the last m_test that started or renewed it
        self._held: list[dict[str, Any]] | None = None  # messages a command caused, sent after its ack
        self.runs: list[SimRun] = []  # the SD card, oldest first
        self._run: SimRun | None = None  # being recorded
        self._outbox: deque[dict[str, Any]] = deque()  # run chunks waiting to go out

        self._upload: dict[str, Any] | None = None  # a route upload in progress
        self._nonce: str | None = None  # the session's challenge (None: no session)
        self.signed_in = False
        self._answered: OrderedDict[tuple[int, str], dict[str, Any]] = OrderedDict()

    # ---- link side ----

    def link_up(self) -> None:
        """An app has connected. Nothing is sent until it says hello."""
        self._end_session()

    def link_down(self) -> None:
        """The app is gone. The boat carries on with whatever it was doing."""
        self._end_session()

    def _end_session(self) -> None:
        self._nonce = None
        self.signed_in = False
        self._answered.clear()
        self._upload = None  # an unfinished upload is dropped; the stored route stays
        self._outbox.clear()  # a download stops
        self._end_motor_test()  # nobody could end it any more

    def receive_line(self, line: str) -> None:
        """One line from the app (without its newline). Bad lines get an `error` answer."""
        decoded = p.decode(line, limit=p.MAX_APP_LINE)
        if decoded.msg is None:
            self._send({"t": p.ERROR, "why": decoded.problem, "text": line[:40]})
            return
        self._handle(decoded.msg)

    # ---- simulator controls ----

    def set_gps(self, fix: bool) -> None:
        self.gps = fix
        self._update_clock()

    def set_sd(self, ok: bool) -> None:
        if self.sd_ok and not ok:
            self.sd_ok = False
            if self._run is not None:  # the run stays unfinished on the card
                self._run.fail()
                self._run = None
            self._event(p.EV_SD_ERROR, "card removed (simulated)")
            if self.mode == p.MODE_MISSION and self.route is not None:
                self.next_wp = len(self.route["wp"])  # the boat code's choice: go to the end
                self._event(p.EV_NOTE, "no SD card: heading for the end point")
        self.sd_ok = ok

    # ---- time ----

    def tick(self, dt: float = TICK_S) -> None:
        """`dt` seconds of real time have passed: move, then send telemetry."""
        self._advance(dt * self.time_factor)
        if self.motor_test != "off" and self._clock() - self._motor_test_at >= MOTOR_TEST_S:
            self._end_motor_test()
        self._send(self.telemetry())
        for _ in range(min(CHUNKS_PER_TICK, len(self._outbox))):
            self._send(self._outbox.popleft())

    async def run(self, period: float = TICK_S) -> None:
        """Run the boat until cancelled: one tick per period."""
        while True:
            self.tick(period)
            await asyncio.sleep(period)

    def _advance(self, seconds: float) -> None:
        # In steps, so samples happen where the boat is and the SD card gets a position per step.
        while seconds > 1e-9:
            step = min(STEP_S, seconds)
            seconds -= step
            before = (self.lat, self.lon)
            self._move(step)
            self.sensor.advance(step)
            if self.mode == p.MODE_MISSION:
                self._since_sample += geo.distance(before, (self.lat, self.lon))
                if self._since_sample >= self.settings["smp_m"] - 1e-6 and self.sensor.sample():
                    self._since_sample = 0.0
            if self._run is not None:
                self._run.add(self.telemetry(real_time=False))

    def _move(self, seconds: float) -> None:
        on_mission = self.mode == p.MODE_MISSION
        drain = BATTERY_DRAIN_MISSION if on_mission else BATTERY_DRAIN_IDLE
        self.battery = max(0.0, self.battery - drain * seconds)
        self.speed = 0.0
        if not on_mission or self.route is None:
            return
        if not self.gps:  # the boat code's decision: no GPS, no driving
            self._stop(p.MODE_STOPPED)
            self._event(p.EV_STOPPED, "no GPS")
            return
        if self.sensor.busy:  # standing still while the sensor measures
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
                self._event(p.EV_FENCE)
                return
            if arrived or geo.distance((self.lat, self.lon), target) <= ARRIVED_WITHIN:
                self.next_wp += 1
                if self.next_wp == len(targets):
                    self._stop(p.MODE_IDLE)
                    self._event(p.EV_MISSION_DONE)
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
            "clock": self.clock_kind,
            "arm": self.arm,
            "mode": self.mode,
            "lat": round(self.lat, 6),
            "lon": round(self.lon, 6),
            "fix": self.gps,
            "hdg": round(self.heading) % 360,
            "spd": round(self.speed * (self.time_factor if real_time else 1), 1),
            "bat": round(self.battery),
            "route": self.route_id,
            "wp": self.next_wp,
            "smp": self.smp,
            "sd": self.sd_ok,
        }

    def _hello(self) -> dict[str, Any]:
        return {"t": p.HELLO, "proto": p.PROTO, "fw": FIRMWARE, "board": BOARD, "boat": self.name,
                "boot": self.boot, "up": round(self._clock() - self._boot_s), "nonce": self._nonce,
                "key": bool(self.key)}

    def _handle(self, msg: dict[str, Any]) -> None:
        cmd = msg["t"]
        cmd_id = p.command_id(msg)
        if cmd_id is None:
            if cmd == p.ESTOP:  # always done, even without a usable id
                self._do_estop()
            self._send({"t": p.ERROR, "why": p.WHY_NO_ID, "text": p.encode(msg, limit=None)[:40]})
            return

        # A re-sent command (same id and type): answer again, but do not do it twice.
        if (cmd_id, cmd) in self._answered:
            self._send(self._answered[(cmd_id, cmd)])
            return

        before = (self.arm, self.mode)
        self._held = []
        try:
            if self.key and not self.signed_in and cmd not in p.UNLOCKED_COMMANDS:
                why, events = p.WHY_LOCKED, []
            elif cmd in p.SENSOR_COMMANDS:
                why, events = self._cmd_sensor(cmd, msg)
            else:
                handler = self._handlers().get(cmd)
                why, events = handler(msg) if handler else (p.WHY_UNKNOWN, [])
        finally:
            held, self._held = self._held, None

        ack: dict[str, Any] = {"t": p.ACK, "id": cmd_id, "cmd": cmd, "ok": why is None}
        if why is not None:
            ack["why"] = why
        self._remember((cmd_id, cmd), ack)
        self._send(ack)
        for m in held:
            self._send(m)
        for what, text in events:
            self._event(what, text)
        if (self.arm, self.mode) != before:
            self._end_motor_test()  # any mode change ends it
            self._send(self.telemetry())  # at once after every mode change

    def _handlers(self) -> dict[str, Callable[[dict[str, Any]], CommandResult]]:
        return {
            p.HELLO: self._cmd_hello, p.AUTH: self._cmd_auth, p.PING: self._cmd_ping,
            p.TIME: self._cmd_time, p.ARM: self._cmd_arm, p.START: self._cmd_start,
            p.DISARM: self._cmd_disarm, p.ESTOP: self._cmd_estop,
            p.ROUTE_BEGIN: self._cmd_route_begin, p.ROUTE_CHUNK: self._cmd_route_chunk,
            p.ROUTE_END: self._cmd_route_end, p.RUNS: self._cmd_runs, p.RUN_GET: self._cmd_run_get,
            p.RUN_STOP: self._cmd_run_stop, p.B_SET: self._cmd_b_set, p.M_TEST: self._cmd_m_test,
        }

    def _cmd_hello(self, _msg: dict[str, Any]) -> CommandResult:
        self._end_session()  # a new session: new challenge, signed out, nothing remembered
        self._nonce = f"{self._rng.getrandbits(64):016x}"
        self._send(self._hello())
        self._send(self.telemetry())
        self.sensor.hello()
        self._send(self._cfg())
        return None, []

    def _cfg(self) -> dict[str, Any]:
        return {"t": p.B_CFG, "set": dict(self.settings),
                "min": {k: lo for k, (lo, _) in SETTINGS_RANGE.items()},
                "max": {k: hi for k, (_, hi) in SETTINGS_RANGE.items()}}

    def _cmd_b_set(self, msg: dict[str, Any]) -> CommandResult:
        # All values checked first: one bad value refuses the whole command (PROTOCOL.md 5.4).
        given = {k: msg[k] for k in SETTINGS_RANGE if k in msg}
        for k, v in given.items():
            lo, hi = SETTINGS_RANGE[k]
            if not isinstance(v, int) or isinstance(v, bool) or not lo <= v <= hi:
                return p.WHY_BAD, []
        if not given:
            return p.WHY_BAD, []
        self.settings.update(given)
        self._send(self._cfg())
        return None, []

    def _cmd_m_test(self, msg: dict[str, Any]) -> CommandResult:
        motor = msg.get("motor")
        if motor not in p.MOTORS:
            return p.WHY_BAD, []
        if motor == "off":
            self._end_motor_test()
            return None, []
        if self.arm == p.ARM_ARMED:
            return p.WHY_ARMED, []
        self._motor_test_at = self._clock()
        if motor == self.motor_test:
            return None, []  # the same motor again: only the time limit restarts
        self.motor_test = motor
        return None, [(p.EV_M_TEST, motor)]

    def _end_motor_test(self) -> None:
        if self.motor_test != "off":
            self.motor_test = "off"
            self._event(p.EV_M_TEST, "off")

    def _cmd_auth(self, msg: dict[str, Any]) -> CommandResult:
        mac = msg.get("mac")
        if not self.key:
            self.signed_in = True
            return None, []
        if self._nonce is None or not isinstance(mac, str):
            return p.WHY_BAD, []
        if mac != p.auth_mac(self._nonce, self.key):
            return p.WHY_BAD_KEY, []
        self.signed_in = True
        return None, []

    def _cmd_ping(self, _msg: dict[str, Any]) -> CommandResult:
        return None, []

    def _cmd_time(self, msg: dict[str, Any]) -> CommandResult:
        utc = msg.get("utc")
        if not (isinstance(utc, int) and not isinstance(utc, bool) and utc > 0):
            return p.WHY_BAD, []
        if self.clock_kind != p.CLOCK_GPS:
            self.clock_kind = p.CLOCK_APP  # the sim's clock is the PC's: nothing else to set
        return None, []

    def _cmd_arm(self, msg: dict[str, Any]) -> CommandResult:
        if self.arm == p.ARM_ARMED:
            return None, []  # already armed: nothing changes
        if self.route is None:
            return p.WHY_NO_ROUTE, []
        if not self.sd_ok:
            return p.WHY_NO_SD, []
        if self.sensor.busy:
            return p.WHY_BUSY, []
        if not self.gps and msg.get("no_fix_ok") is not True:
            return p.WHY_NO_FIX, []
        if self.gps and not geo.inside((self.lat, self.lon), self.route["fence"]):
            return p.WHY_OUTSIDE_FENCE, []
        self.arm = p.ARM_ARMED
        self.mode = p.MODE_READY
        return None, [(p.EV_ARMED, "" if self.gps else "no GPS fix")]

    def _cmd_start(self, _msg: dict[str, Any]) -> CommandResult:
        if self.arm != p.ARM_ARMED:
            return p.WHY_NOT_ARMED, []
        if self.mode == p.MODE_MISSION:
            return None, []  # already running
        if not self.sd_ok:
            return p.WHY_NO_SD, []
        assert self.route is not None  # armed only with a route
        ms = self._ms()
        self._run = SimRun(run_id(ms, self.clock_kind, {r.id for r in self.runs}), ms, self.clock_kind,
                           self.route_id, self.route, FIRMWARE, self.boot)
        self.runs = [*self.runs, self._run][-KEEP_RUNS:]
        self._run.add(self.telemetry(real_time=False))  # where the mission starts
        self.mode = p.MODE_MISSION
        self.next_wp = 0
        self.smp = 0
        self._since_sample = 0.0
        return None, [(p.EV_STARTED, self._run.id)]

    def _cmd_disarm(self, _msg: dict[str, Any]) -> CommandResult:
        if self.arm == p.ARM_DISARMED:
            self.mode = p.MODE_IDLE  # from stopped: back to idle, no event
            return None, []
        self._stop(p.MODE_IDLE)
        return None, [(p.EV_DISARMED, "")]

    def _cmd_estop(self, _msg: dict[str, Any]) -> CommandResult:
        return None, ([(p.EV_ESTOP, "")] if self._do_estop() else [])

    def _do_estop(self) -> bool:
        """Stop at once. False when already stopped (idempotent: no new event)."""
        self._end_motor_test()  # also when already stopped
        if self.mode == p.MODE_STOPPED:
            return False
        self._stop(p.MODE_STOPPED)
        self.sensor.stop()
        return True

    def _cmd_runs(self, _msg: dict[str, Any]) -> CommandResult:
        newest = [r.info() for r in reversed(self.runs[-p.RUNS_LISTED:])]
        parts = [newest[i : i + p.RUNS_PER_MESSAGE] for i in range(0, len(newest), p.RUNS_PER_MESSAGE)] or [[]]
        for i, part in enumerate(parts):
            self._send({"t": p.RUNS, "part": i, "parts": len(parts), "runs": part})
        return None, []

    def _cmd_run_get(self, msg: dict[str, Any]) -> CommandResult:
        if not self.sd_ok:
            return p.WHY_NO_SD, []
        run = next((r for r in self.runs if r.id == msg.get("run")), None)
        if run is None:
            return p.WHY_NO_RUN, []
        if run is self._run:
            return p.WHY_RECORDING, []
        start = msg.get("from", 0)
        if not (isinstance(start, int) and not isinstance(start, bool) and start >= 0):
            return p.WHY_BAD, []
        text = run.text()
        pieces = p.split_chunks(text, p.RUN_PIECE)
        # A new request replaces one that is still going out.
        self._outbox = deque({"t": p.RUN_CHUNK, "run": run.id, "i": i, "n": len(pieces), "d": pieces[i]}
                             for i in range(start, len(pieces)))
        self._outbox.append({"t": p.RUN_END, "run": run.id, "n": len(pieces), "len": len(text), "crc": p.crc32_hex(text)})
        return None, []

    def _cmd_run_stop(self, _msg: dict[str, Any]) -> CommandResult:
        self._outbox.clear()
        return None, []

    def _cmd_sensor(self, cmd: str, msg: dict[str, Any]) -> CommandResult:
        if self.arm == p.ARM_ARMED and cmd != p.S_GET:
            return p.WHY_ARMED, []
        return self.sensor.command(cmd, msg), []

    def _cmd_route_begin(self, msg: dict[str, Any]) -> CommandResult:
        if self.arm == p.ARM_ARMED:
            return p.WHY_ARMED, []
        route_name, n, length, crc = msg.get("route"), msg.get("n"), msg.get("len"), msg.get("crc")
        if not (
            isinstance(route_name, str) and 0 < len(route_name) <= p.MAX_ROUTE_ID
            and isinstance(n, int) and not isinstance(n, bool) and n >= 1
            and isinstance(length, int) and not isinstance(length, bool)
            and 0 < length <= n * p.ROUTE_PIECE
            and isinstance(crc, str) and len(crc) == 8
            and all(c in "0123456789abcdef" for c in crc)
        ):
            return p.WHY_BAD, []
        if length > ROUTE_MEMORY:
            return p.WHY_TOO_BIG, []
        # A new upload replaces one in progress; the stored route is untouched until route_end.
        self._upload = {"route": route_name, "n": n, "len": length, "crc": crc, "pieces": {}}
        return None, []

    def _cmd_route_chunk(self, msg: dict[str, Any]) -> CommandResult:
        if self.arm == p.ARM_ARMED:
            return p.WHY_ARMED, []
        up = self._upload
        i, d = msg.get("i"), msg.get("d")
        if up is None or not isinstance(d, str) or len(d) > p.ROUTE_PIECE:
            return p.WHY_BAD, []
        if not (isinstance(i, int) and not isinstance(i, bool) and 0 <= i < up["n"]):
            return p.WHY_BAD, []
        up["pieces"][i] = d
        return None, []

    def _cmd_route_end(self, _msg: dict[str, Any]) -> CommandResult:
        if self.arm == p.ARM_ARMED:
            return p.WHY_ARMED, []
        up, self._upload = self._upload, None  # one way or another, this upload is over
        if up is None:
            return p.WHY_BAD, []
        if len(up["pieces"]) != up["n"]:
            return p.WHY_INCOMPLETE, []
        text = "".join(up["pieces"][i] for i in range(up["n"]))
        if len(text) != up["len"] or p.crc32_hex(text) != up["crc"]:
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
            self.heading = geo.bearing(route["start"], (route["wp"] or [route["end"]])[0])
        return None, [(p.EV_ROUTE_STORED, self.route_id)]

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

    def _remember(self, key: tuple[int, str], ack: dict[str, Any]) -> None:
        self._answered[key] = ack
        while len(self._answered) > p.REMEMBERED_ACKS:
            self._answered.popitem(last=False)

    def _update_clock(self) -> None:
        if self.gps:
            self.clock_kind = p.CLOCK_GPS  # GPS time wins and stays known

    def _ms(self) -> int:
        """Protocol time: UTC once known (the sim's clock is the PC's), else since start-up."""
        now = self._clock()
        return int((now if self.clock_kind != p.CLOCK_BOOT else now - self._boot_s) * 1000)

    def _send(self, msg: dict[str, Any]) -> None:
        if msg["t"] == p.SAMPLE:
            self.smp += 1
        if self._run is not None and msg["t"] in RECORDED:
            self._run.add(msg)  # the SD card gets it whether or not the radio does
        if self._held is not None:
            self._held.append(msg)
            return
        if self.on_line is not None:
            self.on_line(p.encode(msg, limit=p.MAX_BOAT_LINE))
