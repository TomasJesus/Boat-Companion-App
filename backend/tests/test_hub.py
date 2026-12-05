"""The hub: link <-> session log <-> browsers."""

import asyncio

import pytest

import protocol as p
from app.hub import Hub
from boat_link import BoatLink

from conftest import drain, log_lines, make_log, settle


async def wait_until(condition, timeout=1.0):
    async def poll():
        while not condition():
            await asyncio.sleep(0.005)

    await asyncio.wait_for(poll(), timeout)


@pytest.fixture
async def running(hub):
    await hub.start()
    await wait_until(lambda: hub.link.connected)
    await settle()
    yield hub
    await hub.stop()


async def test_start_connects_and_logs(running):
    kinds = [row[2] for row in log_lines(running.log)]
    texts = [row[3] for row in log_lines(running.log)]
    assert kinds[:2] == ["INFO", "INFO"]
    assert texts[0].startswith("backend started, link sim")
    assert texts[1].startswith("connected: simulated boat")
    assert any(row[2] == "RX" and '"t":"hello"' in row[3] for row in log_lines(running.log))


async def test_a_new_browser_gets_a_status_snapshot_first(running):
    # The boat's first telemetry went out before the link was up, so it was lost (as over
    # a real radio). Send one more.
    running.link.boat.tick()
    await settle()
    queue = running.subscribe()
    first = queue.get_nowait()
    assert first["kind"] == "status"
    assert first["link"]["kind"] == "sim"
    assert first["link"]["connected"] is True
    assert first["link"]["sim"] == {"in_range": True, "dropouts": False, "time_factor": 1.0}
    assert first["estop"]["state"] == "idle"
    assert first["boat"]["hello"]["proto"] == p.PROTO
    assert first["boat"]["tel"]["arm"] == p.ARM_DISARMED


async def test_command_round_trip(running):
    queue = running.subscribe()
    drain(queue)
    reply = await running.handle_client_message({"kind": "cmd", "t": "ping", "ref": "r1"})
    assert reply == {"kind": "cmd_sent", "ref": "r1", "id": 1, "t": "ping"}
    await settle()
    envelopes = drain(queue)
    assert [e["kind"] for e in envelopes] == ["tx", "rx"]
    assert envelopes[0]["msg"] == {"t": "ping", "id": 1}
    assert envelopes[1]["msg"] == {"t": "ack", "id": 1, "cmd": "ping", "ok": True}

    rows = [(row[2], row[3]) for row in log_lines(running.log)]
    tx = rows.index(("TX", '{"t":"ping","id":1}'))
    rx = rows.index(("RX", '{"t":"ack","id":1,"cmd":"ping","ok":true}'))
    assert tx < rx


async def test_command_ids_increase(running):
    first = await running.handle_client_message({"kind": "cmd", "t": "ping"})
    second = await running.handle_client_message({"kind": "cmd", "t": "hello"})
    assert (first["id"], second["id"]) == (1, 2)


async def test_arm_goes_to_the_boat_which_decides(running):
    queue = running.subscribe()
    drain(queue)
    await running.handle_client_message({"kind": "cmd", "t": "arm"})
    await settle()
    ack = [e["msg"] for e in drain(queue) if e["kind"] == "rx"][0]
    assert (ack["cmd"], ack["ok"], ack["why"]) == ("arm", False, p.WHY_NO_ROUTE)


@pytest.mark.parametrize("t", ["route_chunk", "fly", None, 5])
async def test_browsers_cannot_send_other_commands(running, t):
    reply = await running.handle_client_message({"kind": "cmd", "t": t, "ref": 9})
    assert reply["kind"] == "cmd_failed"
    assert reply["ref"] == 9
    assert not any(row[2] == "TX" for row in log_lines(running.log))


@pytest.mark.parametrize("data", [None, [], "cmd", {"t": "ping"}, {"kind": 3}, {"kind": "dance"}])
async def test_unusable_browser_messages_get_an_error_and_a_log_line(running, data):
    reply = await running.handle_client_message(data)
    assert reply["kind"] == "error"
    assert log_lines(running.log)[-1][2] == "WARN"


async def test_notes_and_labels_go_to_the_log_only(running):
    assert await running.handle_client_message({"kind": "label", "text": "lake A"}) is None
    assert await running.handle_client_message({"kind": "note", "text": "windy"}) is None
    rows = log_lines(running.log)
    assert rows[-2][1:] == ["lake A", "LABEL", "lake A"]
    assert rows[-1][1:] == ["lake A", "NOTE", "windy"]
    assert not any(row[2] == "TX" for row in rows)


async def test_commands_fail_cleanly_while_disconnected(hub):
    reply = await hub.handle_client_message({"kind": "cmd", "t": "arm", "ref": "x"})
    assert reply == {"kind": "cmd_failed", "ref": "x", "t": "arm", "why": "the boat is not connected"}


async def test_unknown_and_bad_boat_lines_are_logged_and_forwarded(running):
    queue = running.subscribe()
    drain(queue)
    running.link._received_line('{"t":"surprise"}')
    running.link._received_line("{broken")
    envelopes = drain(queue)
    assert [e["kind"] for e in envelopes] == ["rx", "bad_rx"]
    kinds = [row[2] for row in log_lines(running.log)[-4:]]
    assert kinds == ["RX", "WARN", "RX", "WARN"]


async def test_telemetry_is_remembered_for_new_browsers(running):
    running.link.boat.tick()
    await settle()
    status = running.status()
    assert status["boat"]["tel"]["t"] == p.TEL
    assert status["boat"]["tel_pc_ms"] is not None


class FlakyLink(BoatLink):
    """Fails to connect a given number of times, then connects."""

    kind = "test"

    def __init__(self, failures: int) -> None:
        super().__init__()
        self.failures = failures
        self.attempts = 0
        self.sent: list[str] = []

    @property
    def description(self) -> str:
        return "flaky test link"

    async def connect(self) -> None:
        self.attempts += 1
        if self.attempts <= self.failures:
            raise ConnectionError("not in range")
        self._set_connected(self.description)

    async def disconnect(self) -> None:
        self._set_disconnected("closed")

    async def _write_line(self, line: str) -> None:
        self.sent.append(line)

    def drop(self) -> None:
        self._set_disconnected("out of range")


async def test_reconnects_after_failures_and_after_a_drop(tmp_path):
    link = FlakyLink(failures=2)
    hub = Hub(link, make_log(tmp_path, link), reconnect_delay=0.01)
    await hub.start()
    try:
        await wait_until(lambda: link.connected)
        assert link.attempts == 3
        link.drop()
        await wait_until(lambda: link.attempts == 4 and link.connected)
        # Reconnecting never sends anything to the boat on its own.
        assert link.sent == []
    finally:
        await hub.stop()
    texts = [row[3] for row in log_lines(hub.log)]
    assert texts.count("link: connect failed: not in range") == 1  # reported once, not per attempt
    assert "disconnected: out of range" in texts


async def test_long_outages_are_reported_now_and_then_not_every_attempt(tmp_path):
    link = FlakyLink(failures=31)
    hub = Hub(link, make_log(tmp_path, link), reconnect_delay=0.001)
    await hub.start()
    try:
        await wait_until(lambda: link.connected, timeout=5)
    finally:
        await hub.stop()
    warns = [row[3] for row in log_lines(hub.log) if row[2] == "WARN"]
    assert warns == [
        "link: connect failed: not in range",
        "link: still cannot connect after 15 attempts: not in range",
        "link: still cannot connect after 30 attempts: not in range",
    ]


async def test_sensor_commands_carry_only_their_own_fields(running):
    queue = running.subscribe()
    drain(queue)
    reply = await running.handle_client_message(
        {"kind": "cmd", "t": p.S_LED, "args": {"led": "blue", "id": 99, "t": "arm", "x": 1}})
    assert reply["kind"] == "cmd_sent"
    await settle()
    tx = next(e for e in drain(queue) if e["kind"] == "tx")
    assert tx["msg"] == {"t": p.S_LED, "id": reply["id"], "led": "blue"}


async def test_a_reconnecting_page_gets_the_sensor_picture(running):
    await running.handle_client_message({"kind": "cmd", "t": p.S_READ})
    await settle()
    replay = running.status()["sensor"]
    assert [m["t"] for m in replay[:2]] == [p.SENSOR, p.CAL]  # sent with the boat's hello
    assert replay[-1]["t"] == p.READING


async def test_notes_and_labels_reach_the_log_and_every_page(running):
    queue = running.subscribe()
    drain(queue)
    await running.handle_client_message({"kind": "note", "text": "  lost sight behind the island "})
    await running.handle_client_message({"kind": "label", "text": "site 3"})
    await running.handle_client_message({"kind": "note", "text": "   "})  # empty: ignored
    envelopes = drain(queue)
    assert [(e["kind"], e["text"]) for e in envelopes] == [("note", "lost sight behind the island"), ("label", "site 3")]
    assert running.status()["label"] == "site 3"
    rows = [(row[1], row[2], row[3]) for row in log_lines(running.log)]
    assert ("unlabelled", "NOTE", "lost sight behind the island") in rows
    assert ("site 3", "LABEL", "site 3") in rows


async def test_status_says_since_when_the_link_is_up(running):
    assert isinstance(running.status()["link"]["since_ms"], int)
