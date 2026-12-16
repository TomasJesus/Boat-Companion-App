"""The simulated boat on its own: lines in, lines out. Mostly the safety behaviour."""

import json
import random

import pytest

import protocol as p
from sim import geo
from sim.boat import SimBoat

from conftest import square_route


class Boat(SimBoat):
    """A SimBoat that records what it sends, numbers commands and (by default) opens a
    signed-in session like the app does."""

    def __init__(self, *, signed_in: bool = True, **kwargs):
        super().__init__(clock=lambda: 1_764_870_000.5, rng=random.Random(1), **kwargs)
        self.sent: list[dict] = []
        self.on_line = lambda line: self.sent.append(json.loads(line))
        self.next_id = 1
        if signed_in:
            self.command(p.HELLO)
            hello = next(m for m in self.sent if m["t"] == p.HELLO)
            assert self.command(p.AUTH, mac=p.auth_mac(hello["nonce"]))["ok"]
            self.sent.clear()

    def command(self, t, **fields) -> dict:
        """Send a command; return its ack."""
        cmd_id = self.next_id
        self.next_id += 1
        self.receive_line(p.encode({"t": t, "id": cmd_id, **fields}))
        return [m for m in self.sent if m["t"] == p.ACK and m["id"] == cmd_id][-1]

    def events(self) -> list[str]:
        return [m["what"] for m in self.sent if m["t"] == p.EVENT]

    def upload(self, route, *, skip_chunk=None, bad_crc=False) -> dict:
        """Upload a route the way the app does; return the route_end ack."""
        text = p.route_text(route)
        pieces = p.split_chunks(text, 40)  # small pieces: several chunks even for this route
        crc = "00000000" if bad_crc else p.crc32_hex(text)
        begin = self.command(p.ROUTE_BEGIN, route=p.route_id(text), n=len(pieces), len=len(text), crc=crc)
        assert begin["ok"], begin
        for i, piece in enumerate(pieces):
            if i != skip_chunk:
                assert self.command(p.ROUTE_CHUNK, i=i, d=piece)["ok"]
        return self.command(p.ROUTE_END)

    def run_seconds(self, seconds, dt=0.5):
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
    assert (tel["arm"], tel["mode"], tel["spd"], tel["route"], tel["wp"], tel["smp"], tel["sd"]) == (
        p.ARM_DISARMED, p.MODE_IDLE, 0, None, -1, 0, True)
    assert (tel["ms"], tel["clock"], tel["fix"]) == (1_764_870_000_500, p.CLOCK_GPS, True)


def test_sends_nothing_until_the_app_says_hello():
    boat = Boat(signed_in=False)
    boat.link_up()
    assert boat.sent == []
    ack = boat.command(p.HELLO)
    assert ack["ok"]
    types = [m["t"] for m in boat.sent]
    assert types == [p.ACK, p.HELLO, p.TEL, p.SENSOR, p.CAL, p.B_CFG]  # the answer first, then what it caused
    hello = boat.sent[1]
    assert {k: hello[k] for k in ("proto", "fw", "board", "boat", "key")} == {
        "proto": 1, "fw": "sim-3", "board": "sim", "boat": "sim-boat", "key": True}
    assert len(hello["nonce"]) == 16 and int(hello["nonce"], 16) >= 0
    assert 1 <= hello["boot"] <= 65535


# ---- the key (PROTOCOL.md section 4) ----

def test_locked_until_signed_in():
    boat = Boat(signed_in=False)
    boat.command(p.HELLO)
    assert boat.command(p.ARM)["why"] == p.WHY_LOCKED
    assert boat.command(p.S_LED, led="blue", pct=50)["why"] == p.WHY_LOCKED
    assert boat.command(p.B_SET, smp_m=10)["why"] == p.WHY_LOCKED
    for cmd in (p.PING, p.RUNS, p.S_GET):  # reading is allowed
        assert boat.command(cmd)["ok"], cmd
    assert boat.command(p.TIME, utc=1_764_870_000_000)["ok"]


def test_estop_is_never_locked():
    boat = Boat(signed_in=False)
    assert boat.command(p.ESTOP)["ok"]  # not even a hello before it
    assert boat.telemetry()["mode"] == p.MODE_STOPPED


def test_a_wrong_answer_is_refused_and_a_right_one_signs_in():
    boat = Boat(signed_in=False)
    boat.command(p.HELLO)
    nonce = next(m for m in boat.sent if m["t"] == p.HELLO)["nonce"]
    assert boat.command(p.AUTH, mac="0" * 16)["why"] == p.WHY_BAD_KEY
    assert boat.command(p.AUTH, mac=p.auth_mac(nonce, "other key"))["why"] == p.WHY_BAD_KEY
    assert boat.command(p.AUTH, mac=p.auth_mac(nonce))["ok"]
    assert boat.command(p.ARM)["why"] == p.WHY_NO_ROUTE  # past the lock


def test_a_new_hello_starts_a_new_session(boat):
    boat.command(p.HELLO)
    assert not boat.signed_in
    assert boat.command(p.ARM)["why"] == p.WHY_LOCKED


def test_the_link_dropping_ends_the_session(boat):
    boat.link_down()
    boat.link_up()
    assert boat.command(p.ARM)["why"] == p.WHY_LOCKED


def test_an_empty_key_locks_nothing():
    boat = Boat(signed_in=False, key="")
    boat.command(p.HELLO)
    assert next(m for m in boat.sent if m["t"] == p.HELLO)["key"] is False
    assert boat.command(p.ARM)["why"] == p.WHY_NO_ROUTE


# ---- ids, bad lines ----

def test_a_resent_command_is_answered_again_but_not_done_twice(ready):
    ready.sent.clear()
    ready.receive_line('{"t":"estop","id":500}')
    ready.receive_line('{"t":"estop","id":500}')
    assert [m["t"] for m in ready.sent].count(p.ACK) == 2
    assert ready.events() == [p.EV_ESTOP]


def test_the_same_id_with_another_command_is_a_new_command(boat):
    boat.receive_line('{"t":"ping","id":900}')
    boat.receive_line('{"t":"estop","id":900}')
    assert boat.telemetry()["mode"] == p.MODE_STOPPED


def test_only_the_last_8_answers_are_remembered(boat):
    for _ in range(20):
        boat.command(p.PING)
    assert len(boat._answered) == p.REMEMBERED_ACKS


def test_unknown_commands_are_refused(boat):
    ack = boat.command("fly")
    assert (ack["cmd"], ack["ok"], ack["why"]) == ("fly", False, p.WHY_UNKNOWN)


@pytest.mark.parametrize("bad_id", [None, 0, -1, "1", True])
def test_commands_need_a_usable_id(boat, bad_id):
    msg = {"t": p.PING} if bad_id is None else {"t": p.PING, "id": bad_id}
    boat.receive_line(json.dumps(msg))
    assert [(m["t"], m["why"]) for m in boat.sent] == [(p.ERROR, p.WHY_NO_ID)]


def test_estop_without_an_id_is_still_done(ready):
    ready.receive_line('{"t":"estop"}')
    assert ready.telemetry()["mode"] == p.MODE_STOPPED
    assert any(m["t"] == p.ERROR and m["why"] == p.WHY_NO_ID for m in ready.sent)


def test_bad_lines_get_an_error_answer(boat):
    boat.receive_line("hello?")
    boat.receive_line('{"id":1}')
    boat.receive_line('{"t":"ping","id":1,"d":"' + "a" * 300 + '"}')
    assert [(m["t"], m["why"]) for m in boat.sent] == [
        (p.ERROR, p.WHY_BAD_JSON), (p.ERROR, p.WHY_NO_TYPE), (p.ERROR, p.WHY_TOO_LONG)]
    assert all(len(m["text"]) <= 40 for m in boat.sent)


def test_time_sets_the_clock_when_there_is_no_gps():
    boat = Boat()
    boat.set_gps(False)
    assert boat.telemetry()["clock"] == p.CLOCK_GPS  # GPS time stays known once seen
    nogps = Boat(signed_in=False)
    nogps.gps = False
    nogps.clock_kind = p.CLOCK_BOOT
    assert nogps.telemetry()["ms"] < 10_000  # since start-up
    nogps.command(p.HELLO)
    nogps.command(p.TIME, utc=1_764_870_000_000)
    assert nogps.telemetry()["clock"] == p.CLOCK_APP


# ---- arm / start / disarm ----

def test_arm_needs_a_route(boat):
    assert boat.command(p.ARM)["why"] == p.WHY_NO_ROUTE
    assert boat.telemetry()["arm"] == p.ARM_DISARMED


def test_arm_and_start_need_the_sd_card(boat):
    assert boat.upload(square_route())["ok"]
    boat.set_sd(False)
    assert boat.command(p.ARM)["why"] == p.WHY_NO_SD
    boat.set_sd(True)
    assert boat.command(p.ARM)["ok"]
    boat.set_sd(False)
    assert boat.command(p.START)["why"] == p.WHY_NO_SD
    assert boat.telemetry()["mode"] == p.MODE_READY


def test_arm_needs_a_fix_unless_told_otherwise(boat):
    assert boat.upload(square_route())["ok"]
    boat.set_gps(False)
    assert boat.command(p.ARM)["why"] == p.WHY_NO_FIX
    assert boat.command(p.ARM, no_fix_ok=True)["ok"]
    armed = [m for m in boat.sent if m["t"] == p.EVENT and m["what"] == p.EV_ARMED][-1]
    assert armed["text"] == "no GPS fix"


def test_arm_is_refused_outside_the_geofence(boat):
    assert boat.upload(square_route())["ok"]
    boat.lat += 0.01  # ~1 km north
    assert boat.command(p.ARM)["why"] == p.WHY_OUTSIDE_FENCE
    assert boat.command(p.ARM, no_fix_ok=True)["why"] == p.WHY_OUTSIDE_FENCE  # cannot be skipped


def test_arm_is_refused_while_the_sensor_is_busy(boat):
    assert boat.upload(square_route())["ok"]
    assert boat.command(p.S_TEST)["ok"]
    assert boat.command(p.ARM)["why"] == p.WHY_BUSY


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
    started = [m for m in ready.sent if m["t"] == p.EVENT][-1]
    assert started["text"] == ready.runs[-1].id


def test_telemetry_follows_a_mode_change_at_once(ready):
    ready.sent.clear()
    ready.command(p.START)
    assert [m["t"] for m in ready.sent] == [p.ACK, p.EVENT, p.TEL]
    assert ready.sent[-1]["mode"] == p.MODE_MISSION


def test_arm_and_start_twice_are_harmless(ready):
    assert ready.command(p.ARM)["ok"]
    assert ready.command(p.START)["ok"]
    assert ready.command(p.START)["ok"]
    assert ready.events().count(p.EV_STARTED) == 1


def test_drives_the_route_then_disarms_itself_at_the_end(ready):
    route = square_route()
    ready.command(p.START)
    ready.run_seconds(100)  # 150 m of 300 m (minus a sample stop)
    assert ready.telemetry()["mode"] == p.MODE_MISSION
    assert ready.telemetry()["wp"] == 1
    ready.run_seconds(200)
    tel = ready.telemetry()
    assert (tel["arm"], tel["mode"], tel["wp"], tel["spd"]) == (p.ARM_DISARMED, p.MODE_IDLE, -1, 0)
    assert geo.distance((ready.lat, ready.lon), route["end"]) < 1.0
    assert ready.events()[-1] == p.EV_MISSION_DONE
    assert tel["smp"] >= 4  # a sample every 45 m


def test_stands_still_while_sampling(ready):
    ready.command(p.START)
    ready.run_seconds(31)  # the first sample starts (45 m)
    assert ready.sensor.busy
    where = (ready.lat, ready.lon)
    ready.run_seconds(1)
    assert (ready.lat, ready.lon) == where and ready.telemetry()["spd"] == 0


def test_a_route_without_waypoints_goes_straight_to_the_end(boat):
    route = {**square_route(), "wp": []}
    assert boat.upload(route)["ok"]
    boat.command(p.ARM)
    boat.command(p.START)
    boat.run_seconds(200)
    assert boat.events()[-1] == p.EV_MISSION_DONE


def test_time_factor_makes_it_faster():
    fast = Boat(time_factor=10)
    assert fast.upload(square_route())["ok"]
    fast.command(p.ARM)
    fast.command(p.START)
    fast.run_seconds(1)
    assert fast.telemetry()["spd"] == 15.0  # what is seen in real time: 1.5 m/s x 10
    fast.run_seconds(40)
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
    assert ready.events()[-1] == p.EV_DISARMED


def test_link_loss_does_not_stop_the_boat(ready):
    ready.command(p.START)
    ready.link_down()
    ready.run_seconds(20)
    assert ready.telemetry()["mode"] == p.MODE_MISSION


def test_losing_gps_on_a_mission_stops_the_sim_boat(ready):
    ready.command(p.START)
    ready.run_seconds(5)
    ready.set_gps(False)
    ready.run_seconds(1)
    assert ready.telemetry()["mode"] == p.MODE_STOPPED
    stop = [m for m in ready.sent if m["t"] == p.EVENT][-1]
    assert (stop["what"], stop["text"]) == (p.EV_STOPPED, "no GPS")


def test_losing_the_sd_card_on_a_mission_heads_for_the_end(ready):
    ready.command(p.START)
    ready.run_seconds(5)
    ready.set_sd(False)
    assert p.EV_SD_ERROR in ready.events() and ready.events()[-1] == p.EV_NOTE
    assert ready.telemetry()["sd"] is False
    assert ready.telemetry()["wp"] == 2  # the end point
    assert ready.runs[-1].failed and not ready.runs[-1].done
    ready.run_seconds(200)
    assert ready.events()[-1] == p.EV_MISSION_DONE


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


def test_disarm_after_an_estop_goes_back_to_idle(ready):
    ready.command(p.ESTOP)
    assert ready.command(p.DISARM)["ok"]
    assert ready.telemetry()["mode"] == p.MODE_IDLE
    assert ready.events()[-1] == p.EV_ESTOP  # no disarmed event: it was not armed


def test_can_be_armed_again_after_an_estop(ready):
    ready.command(p.ESTOP)
    assert ready.command(p.ARM)["ok"]
    assert ready.telemetry()["mode"] == p.MODE_READY


# ---- route upload ----

def test_route_upload_stores_the_route_and_puts_the_sim_boat_at_the_start(boat):
    route = square_route()
    ack = boat.upload(route)
    assert ack["ok"]
    rid = p.route_id(p.route_text(route))
    assert boat.telemetry()["route"] == rid
    assert geo.distance((boat.lat, boat.lon), route["start"]) < 0.5
    stored = [m for m in boat.sent if m["t"] == p.EVENT]
    assert [(m["what"], m["text"]) for m in stored] == [(p.EV_ROUTE_STORED, rid)]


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


def test_a_route_too_big_for_the_board_is_refused(boat):
    assert boat.command(p.ROUTE_BEGIN, route="r1", n=5000, len=800_000, crc="00000000")["why"] == p.WHY_TOO_BIG


def test_a_disconnect_drops_an_unfinished_upload(boat):
    boat.command(p.ROUTE_BEGIN, route="r1", n=2, len=10, crc="00000000")
    boat.link_down()
    boat.link_up()
    boat.command(p.HELLO)
    nonce = [m for m in boat.sent if m["t"] == p.HELLO][-1]["nonce"]
    boat.command(p.AUTH, mac=p.auth_mac(nonce))
    assert boat.command(p.ROUTE_CHUNK, i=0, d="x")["why"] == p.WHY_BAD


@pytest.mark.parametrize(
    "fields",
    [
        {"route": "", "n": 1, "len": 10, "crc": "00000000"},
        {"route": "r1", "n": 0, "len": 10, "crc": "00000000"},
        {"route": "r1", "n": 1, "len": 500, "crc": "00000000"},
        {"route": "r1", "n": 1, "len": 10, "crc": "XYZ"},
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


# ---- boat settings (PROTOCOL.md 5.4) ----

def test_boat_settings_are_reported_and_changed(boat):
    assert boat.command(p.B_SET, smp_m=10, other=5)["ok"]  # unknown fields are ignored
    cfg = [m for m in boat.sent if m["t"] == p.B_CFG][-1]
    assert cfg == {"t": p.B_CFG, "set": {"smp_m": 10}, "min": {"smp_m": 1}, "max": {"smp_m": 1000}}
    assert boat.settings["smp_m"] == 10


@pytest.mark.parametrize("fields", [{}, {"other": 1}, {"smp_m": 0}, {"smp_m": 2.5}, {"smp_m": "10"}, {"smp_m": True}])
def test_bad_boat_settings_change_nothing(boat, fields):
    assert boat.command(p.B_SET, **fields)["why"] == p.WHY_BAD
    assert boat.settings["smp_m"] == 45


# ---- motor test (PROTOCOL.md 5.5) ----

def m_test_events(boat) -> list[str]:
    return [m["text"] for m in boat.sent if m["t"] == p.EVENT and m["what"] == p.EV_M_TEST]


def test_motor_test_one_motor_at_a_time_while_disarmed(boat):
    assert boat.command(p.M_TEST, motor="left")["ok"]
    assert boat.command(p.M_TEST, motor="right")["ok"]
    assert boat.command(p.M_TEST, motor="right")["ok"]  # the same again: no new event
    assert boat.command(p.M_TEST, motor="off")["ok"]
    assert boat.command(p.M_TEST, motor="off")["ok"]  # off is always ok
    assert m_test_events(boat) == ["left", "right", "off"]


@pytest.mark.parametrize("fields", [{}, {"motor": "both"}, {"motor": 1}])
def test_motor_test_bad_values_are_refused(boat, fields):
    assert boat.command(p.M_TEST, **fields)["why"] == p.WHY_BAD
    assert boat.motor_test == "off"


def test_motor_test_is_locked_and_refused_while_armed(ready):
    assert ready.command(p.M_TEST, motor="left")["why"] == p.WHY_ARMED
    assert Boat(signed_in=False).command(p.M_TEST, motor="left")["why"] == p.WHY_LOCKED


@pytest.mark.parametrize("end", ["estop", "estop_twice", "arm", "link_down", "hello"])
def test_motor_test_ends_on_estop_mode_change_and_link_loss(boat, end):
    assert boat.upload(square_route())["ok"]
    if end == "estop_twice":
        boat.command(p.ESTOP)  # already stopped: the test is still allowed, and still ended
    assert boat.command(p.M_TEST, motor="left")["ok"]
    if end.startswith("estop"):
        boat.command(p.ESTOP)
    elif end == "arm":
        assert boat.command(p.ARM)["ok"]
    elif end == "link_down":
        boat.link_down()
    else:
        boat.command(p.HELLO)
    assert boat.motor_test == "off"
    assert m_test_events(boat) == ["left", "off"]


def test_motor_test_ends_by_itself_after_20_s(boat):
    now = [1000.0]
    boat._clock = lambda: now[0]
    assert boat.command(p.M_TEST, motor="right")["ok"]
    now[0] += 15
    assert boat.command(p.M_TEST, motor="right")["ok"]  # renews the time limit
    now[0] += 19
    boat.tick()
    assert boat.motor_test == "right"
    now[0] += 1
    boat.tick()
    assert m_test_events(boat) == ["right", "off"]


def test_boat_settings_may_change_on_a_mission(ready):
    ready.command(p.START)
    assert ready.command(p.B_SET, smp_m=20)["ok"]
    ready.run_seconds(14)  # 21 m: the first sample at 20 m
    assert ready.sensor.busy
