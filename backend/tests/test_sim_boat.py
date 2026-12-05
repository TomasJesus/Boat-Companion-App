"""The simulated boat on its own: lines in, lines out. Mostly the safety behaviour."""

import json

import pytest

import protocol as p
from sim import geo
from sim.boat import REMEMBERED_IDS, SimBoat

from conftest import square_route


class Boat(SimBoat):
    """A SimBoat that records what it sends and numbers commands for the test."""

    def __init__(self, **kwargs):
        super().__init__(clock=lambda: 1_764_870_000.5, **kwargs)
        self.sent: list[dict] = []
        self.on_line = lambda line: self.sent.append(json.loads(line))
        self.next_id = 1

    def command(self, t, **fields) -> dict:
        """Send a command; return its ack."""
        cmd_id = self.next_id
        self.next_id += 1
        self.receive_line(p.encode({"t": t, "id": cmd_id, **fields}))
        return next(m for m in self.sent if m["t"] == p.ACK and m["id"] == cmd_id)

    def events(self) -> list[str]:
        return [m["what"] for m in self.sent if m["t"] == p.EVENT]

    def upload(self, route, *, skip_chunk=None, bad_crc=False) -> dict:
        """Upload a route the way the app does; return the route_end ack."""
        text = p.route_text(route)
        pieces = p.split_chunks(text, 40)  # small pieces: several chunks even for this route
        crc = "00000000" if bad_crc else p.crc32_hex(text)
        begin = self.command(p.ROUTE_BEGIN, route=p.route_id(text), n=len(pieces),
                             len=len(text), crc=crc)
        assert begin["ok"], begin
        for i, piece in enumerate(pieces):
            if i != skip_chunk:
                assert self.command(p.ROUTE_CHUNK, i=i, d=piece)["ok"]
        return self.command(p.ROUTE_END)

    def run_seconds(self, seconds, dt=1.0):
        for _ in range(int(seconds / dt)):
            self.tick(dt)


@pytest.fixture
def boat():
    return Boat()


@pytest.fixture
def ready(boat):
    """A boat with the square route, armed."""
    assert boat.upload(square_route())["ok"]
    assert boat.command(p.ARM)["ok"]
    return boat


# ---- boot and basics ----

def test_boots_disarmed_and_idle(boat):
    tel = boat.telemetry()
    assert (tel["arm"], tel["mode"], tel["spd"], tel["route"], tel["wp"]) == (p.ARM_DISARMED, p.MODE_IDLE, 0, None, -1)
    assert tel["ms"] == 1_764_870_000_500


def test_says_hello_when_the_link_comes_up(boat):
    boat.link_up()
    assert boat.sent[0] == {"t": "hello", "proto": p.PROTO, "fw": "sim-2", "board": "sim", "boat": "sim-boat"}
    # then the sensor: its state and the stored calibration's summary
    assert [m["t"] for m in boat.sent[1:]] == [p.SENSOR, p.CAL]


def test_never_moves_while_disarmed(boat):
    assert boat.upload(square_route())["ok"]
    where = (boat.lat, boat.lon)
    boat.run_seconds(60)
    assert (boat.lat, boat.lon) == where
    assert boat.telemetry()["spd"] == 0


def test_a_resent_command_is_answered_again_but_not_done_twice(boat):
    boat.receive_line('{"t":"hello","id":7}')
    boat.receive_line('{"t":"hello","id":7}')
    assert [m["t"] for m in boat.sent] == [p.ACK, p.HELLO, p.ACK]  # the answer first, then what it caused


def test_unknown_commands_are_refused(boat):
    assert boat.command("fly") == {"t": "ack", "id": 1, "cmd": "fly", "ok": False, "why": p.WHY_UNKNOWN}


@pytest.mark.parametrize("bad_id", [None, 0, -1, "1", True])
def test_commands_need_a_positive_integer_id(boat, bad_id):
    msg = {"t": p.ESTOP} if bad_id is None else {"t": p.ESTOP, "id": bad_id}
    boat.receive_line(json.dumps(msg))
    assert boat.sent == [{"t": "ack", "id": None, "cmd": "estop", "ok": False, "why": p.WHY_BAD}]


def test_bad_lines_get_an_error_answer(boat):
    boat.receive_line("hello?")
    boat.receive_line('{"id":1}')
    assert [(m["t"], m["why"]) for m in boat.sent] == [(p.ERROR, p.WHY_BAD_JSON), (p.ERROR, p.WHY_NO_TYPE)]


def test_old_ids_are_forgotten_eventually(boat):
    for _ in range(REMEMBERED_IDS + 50):
        boat.command(p.PING)
    assert len(boat._answered) == REMEMBERED_IDS


# ---- arm / start / disarm ----

def test_arm_needs_a_route(boat):
    assert boat.command(p.ARM)["why"] == p.WHY_NO_ROUTE
    assert boat.telemetry()["arm"] == p.ARM_DISARMED


def test_start_needs_armed(boat):
    assert boat.upload(square_route())["ok"]
    assert boat.command(p.START)["why"] == p.WHY_NOT_ARMED
    assert boat.telemetry()["mode"] == p.MODE_IDLE


def test_arm_then_start(ready):
    assert ready.telemetry()["mode"] == p.MODE_READY
    assert ready.command(p.START)["ok"]
    tel = ready.telemetry()
    assert (tel["arm"], tel["mode"], tel["wp"]) == (p.ARM_ARMED, p.MODE_MISSION, 0)
    assert ready.events() == [p.EV_ROUTE_STORED, p.EV_ARMED, p.EV_STARTED]


def test_arm_and_start_twice_are_harmless(ready):
    assert ready.command(p.ARM)["ok"]
    assert ready.command(p.START)["ok"]
    assert ready.command(p.START)["ok"]
    assert ready.events().count(p.EV_STARTED) == 1


def test_drives_the_route_then_disarms_itself_at_the_end(ready):
    route = square_route()
    ready.command(p.START)
    ready.run_seconds(100)  # 150 m of 300 m
    assert ready.telemetry()["mode"] == p.MODE_MISSION
    assert ready.telemetry()["wp"] == 1
    assert ready.telemetry()["spd"] == 1.5
    ready.run_seconds(110)
    tel = ready.telemetry()
    assert (tel["arm"], tel["mode"], tel["wp"], tel["spd"]) == (p.ARM_DISARMED, p.MODE_IDLE, -1, 0)
    assert geo.distance((ready.lat, ready.lon), route["end"]) < 1.0
    assert ready.events()[-1] == p.EV_MISSION_DONE


def test_time_factor_makes_it_faster():
    fast = Boat(time_factor=10)
    assert fast.upload(square_route())["ok"]
    fast.command(p.ARM)
    fast.command(p.START)
    fast.run_seconds(1)
    assert fast.telemetry()["spd"] == 15.0  # what is seen in real time: 1.5 m/s x 10
    fast.run_seconds(20)  # 210 simulated seconds in all
    assert fast.events()[-1] == p.EV_MISSION_DONE


def test_disarm_stops_a_mission(ready):
    ready.command(p.START)
    ready.run_seconds(10)
    where = (ready.lat, ready.lon)
    assert ready.command(p.DISARM)["ok"]
    ready.run_seconds(30)
    assert (ready.lat, ready.lon) == where
    tel = ready.telemetry()
    assert (tel["arm"], tel["mode"], tel["spd"]) == (p.ARM_DISARMED, p.MODE_IDLE, 0)
    last_event = [m for m in ready.sent if m["t"] == p.EVENT][-1]
    assert (last_event["what"], last_event["text"]) == (p.EV_DISARMED, "mission abandoned")


def test_link_loss_does_not_stop_the_boat(ready):
    ready.command(p.START)
    ready.link_down()
    ready.run_seconds(20)
    assert ready.telemetry()["mode"] == p.MODE_MISSION


# ---- E-stop ----

@pytest.mark.parametrize("before", ["idle", "ready", "mission"])
def test_estop_works_from_every_state(boat, before):
    if before != "idle":
        boat.upload(square_route())
        boat.command(p.ARM)
    if before == "mission":
        boat.command(p.START)
        boat.run_seconds(5)
    assert boat.command(p.ESTOP)["ok"]
    tel = boat.telemetry()
    assert (tel["arm"], tel["mode"], tel["spd"]) == (p.ARM_DISARMED, p.MODE_STOPPED, 0)
    assert boat.events()[-1] == p.EV_ESTOP


def test_estop_is_idempotent(ready):
    ready.command(p.START)
    ready.command(p.ESTOP)
    ready.command(p.ESTOP)  # a second E-stop (new id): accepted, nothing more happens
    assert ready.events().count(p.EV_ESTOP) == 1


def test_can_be_armed_again_after_an_estop(ready):
    ready.command(p.ESTOP)
    assert ready.command(p.ARM)["ok"]
    assert ready.telemetry()["mode"] == p.MODE_READY


# ---- route upload ----

def test_route_upload_stores_the_route_and_puts_the_sim_boat_at_the_start(boat):
    route = square_route()
    ack = boat.upload(route)
    assert ack["ok"]
    assert boat.telemetry()["route"] == p.route_id(p.route_text(route))
    assert geo.distance((boat.lat, boat.lon), route["start"]) < 0.5
    assert boat.events() == [p.EV_ROUTE_STORED]


def test_route_cannot_be_replaced_while_armed(ready):
    stored = ready.route_id
    ack = ready.command(p.ROUTE_BEGIN, route="rnew", n=1, len=10, crc="0" * 8)
    assert ack["why"] == p.WHY_ARMED
    assert ready.route_id == stored


def test_a_missing_chunk_keeps_the_old_route(boat):
    boat.upload(square_route())
    stored = boat.route
    other = square_route(ref=(54.92, 9.79))
    assert boat.upload(other, skip_chunk=1)["why"] == p.WHY_INCOMPLETE
    assert boat.route == stored


def test_a_wrong_checksum_is_refused(boat):
    assert boat.upload(square_route(), bad_crc=True)["why"] == p.WHY_CHECKSUM
    assert boat.route is None


def test_points_outside_the_geofence_are_refused(boat):
    route = square_route()
    route["wp"].append([route["fence"][2][0] + 0.01, route["fence"][2][1]])  # far outside
    assert boat.upload(route)["why"] == p.WHY_BAD
    assert boat.route is None


@pytest.mark.parametrize(
    "fields",
    [
        {"route": "", "n": 1, "len": 10, "crc": "00000000"},
        {"route": "r1", "n": 0, "len": 10, "crc": "00000000"},
        {"route": "r1", "n": 1, "len": 500, "crc": "00000000"},
        {"route": "r1", "n": 1, "len": 10, "crc": "XYZ"},
        {"route": "r1", "n": p.MAX_CHUNKS + 1, "len": 10, "crc": "00000000"},
    ],
)
def test_bad_route_begin_is_refused(boat, fields):
    assert boat.command(p.ROUTE_BEGIN, **fields)["why"] == p.WHY_BAD


def test_chunks_and_end_without_begin_are_refused(boat):
    assert boat.command(p.ROUTE_CHUNK, i=0, d="x")["why"] == p.WHY_BAD
    assert boat.command(p.ROUTE_END)["why"] == p.WHY_BAD


def test_chunk_index_out_of_range_is_refused(boat):
    boat.command(p.ROUTE_BEGIN, route="r1", n=2, len=10, crc="00000000")
    assert boat.command(p.ROUTE_CHUNK, i=2, d="x")["why"] == p.WHY_BAD


# ---- geofence ----

def test_leaving_the_geofence_stops_the_boat():
    """A U-shaped geofence: every point is inside, but the leg from (0,0) to (100,100) cuts
    across the gap of the U. The boat must stop when it leaves the fence."""
    ref = (54.9110, 9.7850)

    def pt(x, y):
        return list(geo.from_xy(x, y, ref))

    route = {
        "start": pt(0, 100),
        "wp": [pt(0, 0), pt(100, 100)],
        "end": pt(100, 0),
        "fence": [pt(-20, -20), pt(120, -20), pt(120, 120), pt(80, 120),
                  pt(80, 20), pt(20, 20), pt(20, 120), pt(-20, 120)],
    }
    boat = Boat()
    assert boat.upload(route)["ok"]
    boat.command(p.ARM)
    boat.command(p.START)
    boat.run_seconds(200)
    tel = boat.telemetry()
    assert (tel["arm"], tel["mode"]) == (p.ARM_DISARMED, p.MODE_STOPPED)
    assert boat.events()[-1] == p.EV_FENCE
    x, y = geo.to_xy((boat.lat, boat.lon), ref)
    assert 15 < x < 30 and 15 < y < 30  # stopped right where it crossed the fence
