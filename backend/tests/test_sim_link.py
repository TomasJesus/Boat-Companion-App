"""SimLink: the BoatLink to the simulated boat."""

import asyncio

import pytest

import protocol as p
from boat_link import LinkBadLine, LinkConnected, LinkDisconnected, LinkMessage
from boat_link.sim import SimLink
from sim.boat import SimBoat

from conftest import settle


@pytest.fixture
def events(sim_link):
    seen = []
    sim_link.add_listener(seen.append)
    return seen


def messages(events):
    return [e.msg for e in events if isinstance(e, LinkMessage)]


async def test_connect_reports_connected_and_the_boat_answers_hello(sim_link, events):
    await sim_link.connect()
    await settle()
    assert sim_link.connected
    assert isinstance(events[0], LinkConnected)
    assert messages(events) == []  # the boat waits for the app's hello
    await sim_link.send({"t": p.HELLO, "id": 1})
    await settle()
    assert [m["t"] for m in messages(events)][:2] == [p.ACK, p.HELLO]


async def test_answers_arrive_after_send_returns_like_over_a_wire(sim_link, events):
    await sim_link.connect()
    await settle()
    events.clear()
    line = await sim_link.send({"t": p.PING, "id": 1})
    assert line == '{"t":"ping","id":1}'
    assert events == []  # nothing delivered inside send()
    await settle()
    assert messages(events) == [{"t": "ack", "id": 1, "cmd": "ping", "ok": True}]
    assert events[0].line == '{"t":"ack","id":1,"cmd":"ping","ok":true}'


async def test_send_while_disconnected_raises(sim_link):
    with pytest.raises(ConnectionError):
        await sim_link.send({"t": p.PING, "id": 1})


async def test_nothing_arrives_while_disconnected(sim_link, events):
    sim_link.boat.tick()
    await settle()
    assert events == []


async def test_disconnect_reports_and_the_boat_keeps_its_state(sim_link, events):
    await sim_link.connect()
    await sim_link.disconnect()
    assert not sim_link.connected
    assert isinstance(events[-1], LinkDisconnected)
    assert sim_link.boat.telemetry()["arm"] == p.ARM_DISARMED


async def test_bad_lines_from_the_boat_are_reported_not_raised(sim_link, events):
    await sim_link.connect()
    sim_link._received_line("garbage\r\n")
    assert events[-1] == LinkBadLine("garbage", p.WHY_BAD_JSON)


async def test_a_failing_listener_does_not_stop_the_others(sim_link, events):
    def broken(_event):
        raise RuntimeError("bug in a listener")

    sim_link._listeners.insert(0, broken)
    await sim_link.connect()
    assert isinstance(events[0], LinkConnected)


async def test_the_boat_runs_from_startup_to_shutdown(events):
    link = SimLink(SimBoat(), period=0.01)
    seen = []
    link.add_listener(seen.append)
    await link.startup()
    await link.connect()
    await asyncio.sleep(0.05)
    await link.shutdown()
    tel = [e for e in seen if isinstance(e, LinkMessage) and e.msg["t"] == p.TEL]
    assert len(tel) >= 2
    assert not link.connected
