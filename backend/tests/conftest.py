"""Shared test helpers. Tests only ever use the simulated boat and temporary folders."""

import asyncio
from pathlib import Path

import pytest

import protocol
from app.hub import Hub
from app.session_log import SessionLog
from boat_link.sim import SimLink
from sim.boat import SimBoat


def make_log(folder: Path, link: SimLink) -> SessionLog:
    return SessionLog(folder, link_kind=link.kind, link_description=link.description,
                      proto=protocol.PROTO)


@pytest.fixture
def sim_link() -> SimLink:
    # A long period: telemetry only when a test calls boat.tick() (plus one at startup).
    return SimLink(SimBoat(clock=lambda: 1_764_870_000.0), period=3600)


@pytest.fixture
def hub(tmp_path: Path, sim_link: SimLink) -> Hub:
    return Hub(sim_link, make_log(tmp_path / "logs", sim_link), data_root=tmp_path,
               reconnect_delay=0.01, ack_timeout=0.05, estop_resend=0.02)


def square_route(ref=(54.9110, 9.7850)) -> dict:
    """A 100 m x 100 m route: start (0,0) -> (100,0) -> (100,100) -> end (0,100), metres
    east / north of ref, inside a geofence 20 m larger on every side."""
    from sim.geo import from_xy

    def pt(x, y):
        return list(from_xy(x, y, ref))

    return {
        "start": pt(0, 0),
        "wp": [pt(100, 0), pt(100, 100)],
        "end": pt(0, 100),
        "fence": [pt(-20, -20), pt(120, -20), pt(120, 120), pt(-20, 120)],
    }


async def session_ready(hub: Hub) -> None:
    """Wait until the hub has opened its session with the boat (hello, auth, time)."""
    for _ in range(200):
        if hub.status()["session"]["state"] == "ready":
            return
        await asyncio.sleep(0.005)
    raise AssertionError(f"no session: {hub.status()['session']}")


async def settle() -> None:
    """Let callbacks scheduled with call_soon (lines 'arriving' from the sim boat) run."""
    for _ in range(5):
        await asyncio.sleep(0)


def drain(queue: asyncio.Queue) -> list[dict]:
    items = []
    while not queue.empty():
        items.append(queue.get_nowait())
    return items


def log_lines(log: SessionLog) -> list[list[str]]:
    """The log's event lines (not the # header), split into columns."""
    text = log.path.read_text(encoding="utf-8")
    return [line.split("\t") for line in text.splitlines() if not line.startswith("#")]
