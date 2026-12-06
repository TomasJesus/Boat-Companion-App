"""Route upload: chunks, acks, re-sends, and never a half route on the boat."""

import asyncio
import json

import pytest

import protocol as p
from app.hub import UploadBusy
from boat_link.sim import SimLink

from conftest import drain, log_lines, session_ready, settle, square_route
from test_hub import wait_until


@pytest.fixture
async def running(hub):
    await hub.start()
    await wait_until(lambda: hub.link.connected)
    await session_ready(hub)
    yield hub
    await hub.stop()


def bigger_route() -> dict:
    """The square route plus 30 waypoints along its first leg: several chunks."""
    route = square_route()
    (lat0, lon0), (lat1, lon1) = route["start"], route["wp"][0]
    extra = [[lat0 + (lat1 - lat0) * k / 31, lon0 + (lon1 - lon0) * k / 31] for k in range(1, 31)]
    route["wp"] = extra + route["wp"]
    return route


async def test_upload_ok(running):
    route = bigger_route()
    queue = running.subscribe()
    drain(queue)
    result = await running.upload_route(route)
    rid = p.route_id(p.route_text(route))
    assert result == {"ok": True, "route": rid}
    assert running.link.boat.route_id == rid
    assert running.link.boat.route["wp"] == p.parse_route_text(p.route_text(route))["wp"]

    uploads = [e for e in drain(queue) if e["kind"] == "upload"]
    total = uploads[0]["total"]
    assert total == len(p.split_chunks(p.route_text(route))) + 2 and total > 3
    assert [u["done"] for u in uploads] == list(range(total + 1)) + [total]
    assert uploads[-1]["state"] == "ok"
    assert running.status()["upload"]["state"] == "ok"

    tx = [json.loads(r[3]) for r in log_lines(running.log) if r[2] == "TX"]
    tx = [m for m in tx if m["t"] not in (p.HELLO, p.AUTH, p.TIME)]
    assert tx[0]["t"] == p.ROUTE_BEGIN and tx[-1]["t"] == p.ROUTE_END
    assert all(len(m["d"]) <= p.ROUTE_PIECE for m in tx if m["t"] == p.ROUTE_CHUNK)


async def test_upload_refused_while_armed(running):
    await running.upload_route(square_route())
    await running.send_command(p.ARM)
    await settle()
    result = await running.upload_route(bigger_route())
    assert result["ok"] is False and result["why"] == p.WHY_ARMED
    assert running.status()["upload"]["state"] == "refused"


async def test_upload_needs_a_connected_boat(hub):
    result = await hub.upload_route(square_route())
    assert result["ok"] is False
    assert result["why"] == "the boat is not connected"


@pytest.mark.parametrize("change", [{"wp": "x"}, {"fence": [[54.9, 9.7], [54.91, 9.7]]}, {"start": [99, 0]}])
async def test_malformed_routes_are_refused_before_sending(running, change):
    before = sum(r[2] == "TX" for r in log_lines(running.log))
    with pytest.raises(ValueError):
        await running.upload_route({**square_route(), **change})
    assert sum(r[2] == "TX" for r in log_lines(running.log)) == before


async def test_only_one_upload_at_a_time(running):
    first = asyncio.create_task(running.upload_route(bigger_route()))
    await asyncio.sleep(0)
    with pytest.raises(UploadBusy):
        await running.upload_route(square_route())
    assert (await first)["ok"]


class LossyLink(SimLink):
    """Loses the boat's first answer to every route command, like a weak radio."""

    def __init__(self, boat):
        super().__init__(boat, period=3600)
        self.lost: set[int] = set()

    def _from_boat(self, line):
        msg = json.loads(line)
        if msg["t"] == p.ACK and msg["cmd"].startswith("route_") and msg["id"] not in self.lost:
            self.lost.add(msg["id"])
            return
        super()._from_boat(line)


async def test_lost_acks_are_recovered_by_resending_the_same_id(tmp_path):
    from app.hub import Hub
    from sim.boat import SimBoat

    from conftest import make_log

    link = LossyLink(SimBoat())
    hub = Hub(link, make_log(tmp_path, link), reconnect_delay=0.01, ack_timeout=0.02)
    await hub.start()
    try:
        await wait_until(lambda: link.connected)
        await session_ready(hub)
        route = bigger_route()
        assert (await hub.upload_route(route))["ok"]
        assert link.boat.route_id == p.route_id(p.route_text(route))
        tx = [json.loads(r[3]) for r in log_lines(hub.log) if r[2] == "TX" and '"route_' in r[3]]
        ids = [m["id"] for m in tx]
        assert len(ids) == 2 * len(set(ids))  # every route command sent exactly twice
    finally:
        await hub.stop()


async def test_link_loss_during_upload_fails_and_keeps_the_old_route(running):
    link = running.link
    await running.upload_route(square_route())
    old = link.boat.route_id

    original = link._write_line
    count = 0

    async def drop_after_three(line):
        nonlocal count
        count += 1
        if count == 3:
            link.set_in_range(False)
            return
        await original(line)

    link._write_line = drop_after_three
    result = await running.upload_route(bigger_route())
    assert result["ok"] is False
    assert "link lost" in result["why"] or "not connected" in result["why"]
    assert link.boat.route_id == old


async def test_upload_ok_remembers_the_route_on_the_boat(running):
    route = square_route()
    assert running.status()["boat_route"] is None
    queue = running.subscribe()
    drain(queue)
    result = await running.upload_route(route)
    stored = running.status()["boat_route"]
    assert stored["id"] == result["route"]
    assert stored["wp"] == p.parse_route_text(p.route_text(route))["wp"]
    envelopes = [e for e in drain(queue) if e["kind"] == "boat_route"]
    assert len(envelopes) == 1 and envelopes[0]["route"] == stored
