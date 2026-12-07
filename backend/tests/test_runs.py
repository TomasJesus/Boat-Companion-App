"""Runs: the simulated SD card, run files, storage, exports, download through the hub, REST."""

import asyncio
import json
import xml.etree.ElementTree as ET

import pytest
from fastapi.testclient import TestClient

import protocol as p
from app import run_data, run_export, runs_store
from app.server import create_app, local_origins
from sim.runs import SimRun

from conftest import session_ready, settle, square_route
from test_sim_boat import Boat


# ---- the simulated boat's SD card ----

def finished(boat: Boat, why_cmd: str | None = None) -> str:
    """Drive the square route (or stop it with `why_cmd`); return the run file."""
    boat.cruise_speed = 20
    assert boat.upload(square_route())["ok"]
    boat.command(p.ARM)
    boat.command(p.START)
    boat.run_seconds(4)
    if why_cmd:
        boat.command(why_cmd)
    boat.run_seconds(60)
    run = boat.runs[-1]
    assert run.done
    return run.text()


def test_a_mission_is_recorded_from_start_to_the_end():
    boat = Boat()
    text = finished(boat)
    run = run_data.parse(text)
    assert run.header["route"] == boat.route_id and len(run.wp) == 2
    assert run.closed and run.close["why"] == p.EV_MISSION_DONE
    assert [e["what"] for e in run.events] == [p.EV_STARTED, p.EV_MISSION_DONE]
    assert len(run.fence) == 4 and run.header["n_wp"] == 2 and run.header["n_fence"] == 4
    assert len(run.tel) >= 30  # a position per simulated 0.5 s (300 m at 20 m/s), not per radio message
    assert run.tel[0]["lat"] == run.header["start"][0]  # recorded from the start point
    assert all(t["spd"] <= 20 for t in run.tel)  # the boat's own speed, not ×time factor


def test_the_sd_card_keeps_what_the_radio_lost():
    boat = Boat()
    boat.cruise_speed = 20
    assert boat.upload(square_route())["ok"]
    boat.command(p.ARM)
    boat.command(p.START)
    boat.on_line = lambda line: None  # out of range from here on
    boat.run_seconds(60)
    run = run_data.parse(boat.runs[-1].text())
    assert run.closed and run.close["why"] == p.EV_MISSION_DONE and len(run.tel) >= 10


def test_an_estop_closes_the_run():
    run = run_data.parse(finished(Boat(), p.ESTOP))
    assert run.close["why"] == p.EV_ESTOP


def test_runs_are_listed_and_sent_in_chunks():
    boat = Boat()
    text = finished(boat)
    boat.command(p.RUNS)
    last = [m for m in boat.sent if m["t"] == p.RUNS][-1]
    assert (last["part"], last["parts"]) == (0, 1)
    listing = last["runs"]
    assert listing[0]["id"] == boat.runs[-1].id and listing[0]["crc"] == p.crc32_hex(text) and listing[0]["done"]
    assert boat.command(p.RUN_GET, run=listing[0]["id"], **{"from": 1})["ok"]
    boat.run_seconds(30)
    chunks = [m for m in boat.sent if m["t"] == p.RUN_CHUNK]
    end = [m for m in boat.sent if m["t"] == p.RUN_END][-1]
    assert chunks[0]["i"] == 1 and end["n"] == chunks[0]["n"] and end["len"] == len(text)
    assert "".join(c["d"] for c in chunks) == text[p.RUN_PIECE:]


def test_the_list_comes_in_parts_of_four_newest_first():
    boat = Boat()
    for _ in range(14):
        finished(boat)
    boat.sent.clear()
    boat.command(p.RUNS)
    parts = [m for m in boat.sent if m["t"] == p.RUNS]
    assert [(m["part"], m["parts"], len(m["runs"])) for m in parts] == [(0, 3, 4), (1, 3, 4), (2, 3, 4)]
    ids = [r["id"] for m in parts for r in m["runs"]]
    assert ids == [r.id for r in reversed(boat.runs[-12:])]


def test_an_empty_card_is_one_empty_part():
    boat = Boat()
    boat.command(p.RUNS)
    assert [m for m in boat.sent if m["t"] == p.RUNS] == [{"t": p.RUNS, "part": 0, "parts": 1, "runs": []}]


def test_a_card_failure_leaves_an_unfinished_run_that_can_be_downloaded():
    boat = Boat()
    boat.cruise_speed = 20
    assert boat.upload(square_route())["ok"]
    boat.command(p.ARM)
    boat.command(p.START)
    boat.run_seconds(3)
    boat.set_sd(False)
    boat.run_seconds(60)
    assert boat.command(p.RUN_GET, run=boat.runs[-1].id)["why"] == p.WHY_NO_SD
    boat.set_sd(True)
    boat.command(p.RUNS)
    info = [m for m in boat.sent if m["t"] == p.RUNS][-1]["runs"][0]
    assert info["done"] is False and info["end_ms"] is None
    assert not run_data.parse(boat.runs[-1].text()).closed
    assert boat.command(p.RUN_GET, run=info["id"])["ok"]


def test_run_get_refusals():
    boat = Boat()
    assert boat.command(p.RUN_GET, run="nope")["why"] == p.WHY_NO_RUN
    boat.cruise_speed = 0.1
    assert boat.upload(square_route())["ok"]
    boat.command(p.ARM)
    boat.command(p.START)
    assert boat.command(p.RUN_GET, run=boat.runs[-1].id)["why"] == p.WHY_RECORDING


def test_losing_the_link_stops_a_download():
    boat = Boat()
    finished(boat)
    boat.command(p.RUN_GET, run=boat.runs[-1].id)
    boat.link_down()
    assert not boat._outbox


# ---- run files ----

def test_a_damaged_line_is_skipped_and_counted():
    text = finished(Boat())
    lines = text.splitlines()
    lines[3] = lines[3][:10]
    run = run_data.parse("\n".join(lines) + "\n")
    assert run.bad_lines == 1 and run.closed  # the close record still counts it
    assert 290 <= run_data.review(run)["stats"]["distance_m"] <= 310  # the square route: 300 m


def test_an_unclosed_file_is_not_complete():
    text = finished(Boat())
    assert not run_data.parse(text.rsplit("\n", 2)[0] + "\n").closed


def test_complete_prefix_stops_at_the_first_gap_and_a_full_line():
    assert run_data.complete_prefix({0: '{"a":1}\n{"b"', 1: ':2}\n{"c', 3: "x"}) == '{"a":1}\n{"b":2}\n'


# ---- storage and exports ----

def test_sd_import_then_list_and_load(tmp_path):
    text = finished(Boat())
    meta = runs_store.import_sd(tmp_path, "RUN1.JSONL", text)
    assert meta["complete"] and meta["source"] == "sd" and meta["samples"] >= 0
    assert runs_store.import_sd(tmp_path, "again.jsonl", text).get("already")
    assert [m["id"] for m in runs_store.list_runs(tmp_path)] == [meta["id"]]
    review = runs_store.load(tmp_path, meta["id"])
    assert review["route"]["start"] and review["track"] and review["closed"]


def test_import_refuses_files_without_a_run(tmp_path):
    with pytest.raises(runs_store.RunFileError):
        runs_store.import_sd(tmp_path, "x.txt", "hello\nworld\n")


def test_run_ids_cannot_leave_the_runs_folder(tmp_path):
    for bad in ("..", "../x", "a/b", "", "a" * 41):
        with pytest.raises(runs_store.RunFileError):
            runs_store.folder(tmp_path, bad)


def test_exports():
    run = run_data.parse(finished(Boat()))
    gj = json.loads(run_export.geojson("r1", run))
    assert {f["properties"]["role"] for f in gj["features"]} >= {"start", "waypoints", "end", "geofence", "track"}
    root = ET.fromstring(run_export.gpx("r1", run))
    assert root.find("{http://www.topografix.com/GPX/1/1}trk") is not None
    tel = run_export.telemetry_csv(run).splitlines()
    assert tel[0].startswith("time_utc,ms,clock,lat,lon") and len(tel) == len(run.tel) + 1
    assert run_export.samples_csv(run).startswith("time_utc,n,ms,lat,lon,fix,says,text")


def test_samples_are_the_boats_sample_records():
    boat = Boat()
    boat.cruise_speed = 1.5
    assert boat.upload(square_route())["ok"]
    boat.command(p.ARM)
    boat.command(p.START)
    boat.run_seconds(300)
    run = run_data.parse(boat.runs[-1].text())
    assert len(run.samples) >= 4
    review = run_data.review(run)
    first = review["samples"][0]
    assert set(first) == set(run_data.SAMPLE_FIELDS) and first["says"] in p.SAYS
    assert sum(review["stats"]["by_says"].values()) == len(run.samples)
    rows = run_export.samples_csv(run).splitlines()
    assert len(rows) == len(run.samples) + 1


# ---- download through the hub ----

@pytest.fixture
async def running(hub, monkeypatch):
    monkeypatch.setattr("sim.boat.CHUNKS_PER_TICK", 3)  # a slow radio: a download takes several ticks
    hub.download_idle = 0.3
    await hub.start()
    for _ in range(100):
        if hub.link.connected:
            break
        await asyncio.sleep(0.005)
    await session_ready(hub)
    yield hub
    await hub.stop()


async def make_run(hub) -> str:
    boat = hub.link.boat
    boat.cruise_speed = 60
    assert (await hub.upload_route(square_route()))["ok"]
    await hub.send_command(p.ARM)
    await hub.send_command(p.START)
    for _ in range(60):
        boat.tick(0.5)
    await settle()
    assert boat.runs[-1].done
    return boat.runs[-1].id


async def pump(hub, task, ticks=200, after=None):
    """Let the boat send its chunks (100 per tick) until the download finishes."""
    for n in range(ticks):
        if task.done():
            break
        if after and n == 2:  # after the first chunks went out
            after()
        hub.link.boat.tick(0)
        await settle()
    return await task


async def test_a_download_is_complete_when_every_chunk_and_the_crc_match(running, tmp_path):
    run_id = await make_run(running)
    result = await pump(running, asyncio.create_task(running.download_run(run_id, tmp_path / "runs")))
    assert result["state"] == "complete" and result["crc_ok"]
    saved = (tmp_path / "runs" / run_id / "run.jsonl").read_text(encoding="utf-8")
    assert saved == running.link.boat.runs[-1].text()
    assert running.status()["download"]["state"] == "complete"


async def test_a_lost_link_leaves_an_incomplete_run_that_can_be_resumed(running, tmp_path):
    run_id = await make_run(running)
    first = await pump(running, asyncio.create_task(running.download_run(run_id, tmp_path / "runs")),
                       after=lambda: running.link.set_in_range(False))
    assert first["state"] == "incomplete" and not first["complete"]
    got, total = first["chunks"]
    assert 0 < got < total
    running.link.set_in_range(True)
    await session_ready(running)
    second = await pump(running, asyncio.create_task(running.download_run(run_id, tmp_path / "runs")))
    assert second["state"] == "complete"
    assert not (tmp_path / "runs" / run_id / "partial.json").exists()


async def test_a_wrong_checksum_is_never_complete(running, tmp_path):
    run_id = await make_run(running)
    task = asyncio.create_task(running.download_run(run_id, tmp_path / "runs"))

    def spoil():
        chunk = running.link.boat._outbox[0]
        chunk["d"] = chunk["d"][:-1] + "#"

    result = await pump(running, task, after=spoil)
    assert result["state"] == "incomplete" and "checksum" in result["why"]


async def test_a_chunk_that_lost_bytes_is_asked_for_again(running, tmp_path):
    # Seen on the real boat: the radio dropped bytes inside a chunk that was still valid JSON.
    run_id = await make_run(running)
    task = asyncio.create_task(running.download_run(run_id, tmp_path / "runs"))

    def spoil():
        chunk = running.link.boat._outbox[0]
        assert chunk["i"] < chunk["n"] - 1
        chunk["d"] = chunk["d"][:100] + chunk["d"][150:]

    first = await pump(running, task, after=spoil)
    assert first["state"] == "incomplete" and first["why"] == "chunks missing"
    second = await pump(running, asyncio.create_task(running.download_run(run_id, tmp_path / "runs")))
    assert second["state"] == "complete"
    saved = (tmp_path / "runs" / run_id / "run.jsonl").read_text(encoding="utf-8")
    assert saved == running.link.boat.runs[-1].text()


async def test_a_short_last_chunk_is_the_only_one_fetched_again(running, tmp_path):
    run_id = await make_run(running)
    task = asyncio.create_task(running.download_run(run_id, tmp_path / "runs"))

    def spoil():
        last = running.link.boat._outbox[-2]  # the one before run_end
        assert last["i"] == last["n"] - 1 and len(last["d"]) > 1
        last["d"] = last["d"][:-1]

    first = await pump(running, task, after=spoil)
    assert first["state"] == "incomplete" and first["why"] == "last chunk damaged"
    got, total = first["chunks"]
    assert got == total - 1
    second = await pump(running, asyncio.create_task(running.download_run(run_id, tmp_path / "runs")))
    assert second["state"] == "complete"


async def test_downloading_an_unknown_run_is_refused(running, tmp_path):
    result = await running.download_run("r999", tmp_path / "runs")
    assert result["state"] == "refused" and result["why"] == p.WHY_NO_RUN


# ---- REST ----

@pytest.fixture
def client(hub, tmp_path):
    opened = []
    app = create_app(hub, allowed_origins=local_origins(8765), frontend_dir=None,
                     runs_dir=tmp_path / "runs", open_folder=opened.append)
    (tmp_path / "runs").mkdir()
    with TestClient(app) as c:
        c.opened = opened
        yield c


def test_import_list_load_export_open(client, tmp_path):
    text = finished(Boat())
    meta = client.post("/api/runs/import?name=RUN1.JSONL", content=text.encode()).json()
    assert meta["complete"]
    assert [r["id"] for r in client.get("/api/runs").json()["runs"]] == [meta["id"]]
    assert client.get(f"/api/runs/{meta['id']}").json()["track"]
    for kind in run_export.EXPORTS:
        response = client.get(f"/api/runs/{meta['id']}/export/{kind}")
        assert response.status_code == 200 and "attachment" in response.headers["content-disposition"]
    assert len(list((tmp_path / "runs" / meta["id"]).iterdir())) == 2 + len(run_export.EXPORTS)
    assert client.post(f"/api/runs/{meta['id']}/open").status_code == 200
    assert client.opened == [tmp_path / "runs" / meta["id"]]


def test_bad_run_requests(client):
    assert client.get("/api/runs/nope").status_code == 404
    assert client.get("/api/runs/a.b").status_code == 400
    assert client.post("/api/runs/import", content=b"not a run").status_code == 400
    assert client.get("/api/runs/x/export/pdf").status_code == 404
    assert client.post("/api/runs/import", content=b"x", headers={"origin": "http://evil.example"}).status_code == 403


def test_the_simulated_sd_card_file_can_be_saved(client, hub):
    run = SimRun("r1", 0, p.CLOCK_GPS, "rx", square_route(), "sim-3", 1)
    run.close(1, p.EV_MISSION_DONE)
    hub.link.boat.runs.append(run)
    response = client.get("/api/sim/sd/r1")
    assert response.status_code == 200 and response.text == run.text()
    assert client.get("/api/sim/sd/nope").status_code == 404


async def test_a_download_that_gets_nothing_leaves_an_sd_import_alone(running, tmp_path):
    run_id = await make_run(running)
    runs_store.import_sd(tmp_path / "runs", "RUN1.JSONL", running.link.boat.runs[-1].text())
    running.link.set_in_range(False)  # nothing can arrive
    result = await running.download_run(run_id, tmp_path / "runs")
    assert result["state"] == "failed"
    meta = runs_store.read_meta(tmp_path / "runs", run_id)
    assert meta["source"] == "sd" and meta["complete"]
