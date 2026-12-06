"""The FastAPI app through its HTTP / WebSocket interface (TestClient runs the lifespan)."""

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.server import create_app, local_origins

from conftest import log_lines

PORT = 8765


@pytest.fixture
def client(hub):
    app = create_app(hub, allowed_origins=local_origins(PORT), frontend_dir=None)
    with TestClient(app) as c:
        yield c


def receive_until(ws, condition, limit=20):
    """Receive envelopes until one matches; return all received."""
    got = []
    for _ in range(limit):
        got.append(ws.receive_json())
        if condition(got[-1]):
            return got
    raise AssertionError(f"no matching envelope in {got}")


def test_status(client):
    status = client.get("/api/status").json()
    assert status["link"]["kind"] == "sim"
    assert status["proto"] == 1
    assert status["log_file"].endswith(".txt")


def test_root_explains_that_the_frontend_is_not_built(client):
    response = client.get("/")
    assert response.status_code == 200
    assert "not built yet" in response.text


def test_websocket_snapshot_then_command_round_trip(client, hub):
    with client.websocket_connect("/ws") as ws:
        first = ws.receive_json()
        assert first["kind"] == "status"
        ws.send_json({"kind": "cmd", "t": "ping", "ref": "a"})
        got = receive_until(ws, lambda e: e["kind"] == "rx" and e["msg"]["t"] == "ack")
    kinds = [e["kind"] for e in got]
    assert "tx" in kinds and "cmd_sent" in kinds
    n = next(e["id"] for e in got if e["kind"] == "cmd_sent")
    assert got[-1]["msg"] == {"t": "ack", "id": n, "cmd": "ping", "ok": True}
    assert got[-1]["line"] == f'{{"t":"ack","id":{n},"cmd":"ping","ok":true}}'
    assert ("TX", f'{{"t":"ping","id":{n}}}') in [(r[2], r[3]) for r in log_lines(hub.log)]


def test_websocket_reports_unusable_messages(client):
    with client.websocket_connect("/ws") as ws:
        ws.receive_json()
        ws.send_text("this is not json")
        got = receive_until(ws, lambda e: e["kind"] == "error")
    assert got[-1]["why"]


@pytest.mark.parametrize("origin", [f"http://127.0.0.1:{PORT}", "http://localhost:5173"])
def test_websocket_accepts_our_own_pages(client, origin):
    with client.websocket_connect("/ws", headers={"origin": origin}) as ws:
        assert ws.receive_json()["kind"] == "status"


@pytest.mark.parametrize("origin", ["http://evil.example", f"http://127.0.0.1:{PORT + 1}", "null"])
def test_websocket_refuses_other_web_pages(client, hub, origin):
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect("/ws", headers={"origin": origin}) as ws:
            ws.receive_json()
    assert any(r[2] == "WARN" and "refused a WebSocket" in r[3] for r in log_lines(hub.log))


# ---- M2: route upload and simulator range over HTTP ----

def test_route_upload_endpoint(client, hub):
    from conftest import square_route

    response = client.post("/api/route/upload", json=square_route(),
                           headers={"origin": f"http://127.0.0.1:{PORT}"})
    assert response.status_code == 200
    assert response.json()["ok"] is True
    assert hub.link.boat.route is not None


@pytest.mark.parametrize(
    ("body", "status"),
    [({"start": [1, 2]}, 422), ({"start": [0, 0], "wp": [], "end": [0, 0], "fence": []}, 400)],
)
def test_route_upload_rejects_bad_routes(client, body, status):
    assert client.post("/api/route/upload", json=body).status_code == status


def test_other_web_pages_cannot_upload_or_touch_the_sim(client, hub):
    from conftest import square_route

    evil = {"origin": "http://evil.example"}
    assert client.post("/api/route/upload", json=square_route(), headers=evil).status_code == 403
    assert client.post("/api/sim/range", json={"in_range": False}, headers=evil).status_code == 403
    assert hub.link.boat.route is None
    assert hub.link.in_range


def test_sim_speed_endpoint(client, hub):
    assert client.post("/api/sim/speed", json={"time_factor": 20}).json() == {"time_factor": 20}
    assert hub.link.boat.time_factor == 20
    assert client.get("/api/status").json()["link"]["sim"]["time_factor"] == 20
    assert client.post("/api/sim/speed", json={"time_factor": 0}).status_code == 422
    assert client.post("/api/sim/speed", json={"time_factor": 5}, headers={"Origin": "https://evil.example"}).status_code == 403


def test_sim_range_endpoint(client):
    assert client.post("/api/sim/range", json={"in_range": False}).json() == {"in_range": False}
    status = client.get("/api/status").json()
    assert status["link"]["connected"] is False
    assert status["link"]["sim"]["in_range"] is False
    client.post("/api/sim/range", json={"in_range": True})
