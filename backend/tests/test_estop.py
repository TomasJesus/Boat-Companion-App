"""E-stop in the backend: re-sent until the boat confirms, across link drops."""

import json

import pytest

import protocol as p
from app.hub import ESTOP_CONFIRMED, ESTOP_IDLE, ESTOP_SENDING, ESTOP_UNREACHABLE, Hub

from conftest import drain, log_lines, make_log, session_ready, settle, square_route
from test_hub import FlakyLink, wait_until


@pytest.fixture
async def running(hub):
    await hub.start()
    await wait_until(lambda: hub.link.connected)
    await session_ready(hub)
    yield hub
    await hub.stop()


def estops(link) -> list[dict]:
    """The E-stops a test link was asked to send (it also gets the session's hello)."""
    return [m for m in (json.loads(line) for line in link.sent) if m["t"] == p.ESTOP]


def estop_states(envelopes):
    return [e["state"] for e in envelopes if e["kind"] == "estop"]


async def test_estop_is_confirmed_and_the_boat_stops(running):
    boat = running.link.boat
    await running.upload_route(square_route())
    await running.send_command(p.ARM)
    await running.send_command(p.START)
    await settle()
    assert boat.mode == p.MODE_MISSION

    queue = running.subscribe()
    reply = await running.handle_client_message({"kind": "cmd", "t": "estop", "ref": "stop"})
    assert reply["kind"] == "cmd_sent"
    await wait_until(lambda: running.status()["estop"]["state"] == ESTOP_CONFIRMED)
    assert (boat.arm, boat.mode) == (p.ARM_DISARMED, p.MODE_STOPPED)
    assert estop_states(drain(queue))[-1] == ESTOP_CONFIRMED
    texts = [row[3] for row in log_lines(running.log)]
    assert f"E-STOP pressed (id {reply['id']})" in texts
    assert f"E-STOP confirmed by the boat (id {reply['id']})" in texts


async def test_estop_is_resent_with_the_same_id_until_acknowledged(tmp_path):
    link = FlakyLink(failures=0)  # a link with no boat behind it: nobody answers
    hub = Hub(link, make_log(tmp_path, link), reconnect_delay=0.01, estop_resend=0.01)
    await hub.start()
    try:
        await wait_until(lambda: link.connected)
        cmd_id = hub.estop()
        await wait_until(lambda: len(estops(link)) >= 4)
        assert {m["id"] for m in estops(link)} == {cmd_id}
        assert hub.status()["estop"]["state"] == ESTOP_SENDING

        link._received_line(json.dumps({"t": "ack", "id": cmd_id, "cmd": "estop", "ok": True}))
        assert hub.status()["estop"]["state"] == ESTOP_CONFIRMED
        sent = len(estops(link))
        await settle()
        await wait_until(lambda: hub._estop_task.done())
        assert len(estops(link)) <= sent + 1  # at most one send already under way
    finally:
        await hub.stop()


async def test_pressing_again_while_unconfirmed_reuses_the_id(tmp_path):
    link = FlakyLink(failures=0)
    hub = Hub(link, make_log(tmp_path, link), reconnect_delay=0.01, estop_resend=10)
    await hub.start()
    try:
        await wait_until(lambda: link.connected)
        first = hub.estop()
        await wait_until(lambda: len(estops(link)) == 1)
        assert hub.estop() == first
        await wait_until(lambda: len(estops(link)) == 2)  # sent again at once, not after 10 s
    finally:
        await hub.stop()


async def test_estop_while_out_of_range_says_unreachable_then_goes_out_on_reconnect(running):
    link = running.link
    boat = link.boat
    queue = running.subscribe()
    link.set_in_range(False)
    await settle()

    reply = await running.handle_client_message({"kind": "cmd", "t": "estop"})
    assert reply["kind"] == "cmd_sent"  # never refused, even with the link down
    await wait_until(lambda: running.status()["estop"]["state"] == ESTOP_UNREACHABLE)
    assert boat.mode == p.MODE_IDLE  # it has not reached the boat

    link.set_in_range(True)
    await wait_until(lambda: running.status()["estop"]["state"] == ESTOP_CONFIRMED)
    assert boat.mode == p.MODE_STOPPED
    assert estop_states(drain(queue)) == [ESTOP_SENDING, ESTOP_UNREACHABLE, ESTOP_SENDING, ESTOP_CONFIRMED]


async def test_a_link_drop_while_sending_shows_unreachable(tmp_path):
    link = FlakyLink(failures=0)
    hub = Hub(link, make_log(tmp_path, link), reconnect_delay=10, estop_resend=0.01)
    await hub.start()
    try:
        await wait_until(lambda: link.connected)
        hub.estop()
        await wait_until(lambda: len(estops(link)) >= 1)
        link.drop()
        assert hub.status()["estop"]["state"] == ESTOP_UNREACHABLE
    finally:
        await hub.stop()


async def test_confirmed_estop_clears_when_the_boat_is_armed_again(running):
    await running.upload_route(square_route())
    first = running.estop()
    await wait_until(lambda: running.status()["estop"]["state"] == ESTOP_CONFIRMED)

    await running.send_command(p.ARM)
    await settle()
    running.link.boat.tick()
    await settle()
    assert running.status()["estop"]["state"] == ESTOP_IDLE

    second = running.estop()
    assert second != first
    await wait_until(lambda: running.status()["estop"]["state"] == ESTOP_CONFIRMED)
