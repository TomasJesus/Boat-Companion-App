"""Saved route files: safe names, save / load / list, and the REST endpoints."""

import pytest
from fastapi.testclient import TestClient

from app import routes_store
from app.server import create_app, local_origins

PORT = 8765


def geojson(name="Lake test 1", draft=False) -> dict:
    return {"type": "FeatureCollection", "properties": {"name": name, "draft": draft}, "features": []}


@pytest.mark.parametrize("name, file", [
    ("Lake test 1", "Lake test 1.geojson"),
    ("../../evil", "______evil.geojson"),
    ("a/b\\c:d", "a_b_c_d.geojson"),
    ("  spaced  ", "spaced.geojson"),
])
def test_file_name_is_always_a_plain_name(name, file):
    assert routes_store.file_name(name) == file


@pytest.mark.parametrize("name", ["", "   ", "///", ".."])
def test_file_name_needs_a_letter_or_digit(name):
    with pytest.raises(routes_store.RouteFileError):
        routes_store.file_name(name)


def test_save_load_list(tmp_path):
    file = routes_store.save(tmp_path, "Lake test 1", geojson())
    assert routes_store.load(tmp_path, file) == geojson()
    routes_store.save(tmp_path, "Draft", geojson("Draft", draft=True))
    listed = routes_store.list_routes(tmp_path)
    assert {e["file"] for e in listed} == {"Lake test 1.geojson", "Draft.geojson"}
    assert {e["name"]: e["draft"] for e in listed} == {"Lake test 1": False, "Draft": True}


def test_save_refuses_what_is_not_a_feature_collection(tmp_path):
    with pytest.raises(routes_store.RouteFileError):
        routes_store.save(tmp_path, "x", {"type": "Feature"})


def test_load_refuses_paths(tmp_path):
    with pytest.raises(routes_store.RouteFileError):
        routes_store.load(tmp_path, "../secret.geojson")


def test_unreadable_file_is_listed_as_such(tmp_path):
    (tmp_path / "broken.geojson").write_text("{not json", encoding="utf-8")
    assert routes_store.list_routes(tmp_path)[0]["unreadable"] is True


@pytest.fixture
def client(hub, tmp_path):
    folder = tmp_path / "routes"
    folder.mkdir()
    app = create_app(hub, allowed_origins=local_origins(PORT), frontend_dir=None, routes_dir=folder)
    with TestClient(app) as c:
        yield c


def test_rest_round_trip(client):
    saved = client.put("/api/routes/Lake test 1", json=geojson())
    assert saved.status_code == 200 and saved.json() == {"file": "Lake test 1.geojson"}
    listed = client.get("/api/routes").json()["routes"]
    assert [e["name"] for e in listed] == ["Lake test 1"]
    assert client.get("/api/routes/Lake test 1.geojson").json() == geojson()
    assert client.get("/api/routes/nothing.geojson").status_code == 404


def test_rest_refuses_bad_files_and_other_sites(client):
    assert client.put("/api/routes/x", json={"type": "nope"}).status_code == 400
    assert client.put("/api/routes/x", json=geojson(), headers={"Origin": "https://evil.example"}).status_code == 403
    assert client.get("/api/routes", headers={"Origin": "https://evil.example"}).status_code == 403
