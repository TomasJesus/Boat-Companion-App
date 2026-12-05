"""Place search: never reaches the internet in tests (a fake fetch stands in)."""

import time

import pytest
from fastapi.testclient import TestClient

from app.geocode import GeocodeError, Geocoder
from app.server import create_app, local_origins

ANSWER = [
    {"display_name": "Sønderborg, Denmark", "lat": "54.909", "lon": "9.792",
     "boundingbox": ["54.88", "54.95", "9.74", "9.86"]},
    {"display_name": "no coordinates"},  # unusable: skipped
]


class FakeFetch:
    def __init__(self, answer=ANSWER, error: Exception | None = None) -> None:
        self.answer = answer
        self.error = error
        self.calls: list[tuple[str, float]] = []

    def __call__(self, query: str):
        self.calls.append((query, time.monotonic()))
        if self.error:
            raise self.error
        return self.answer


async def test_reads_places_and_caches_them():
    fetch = FakeFetch()
    g = Geocoder(fetch, min_interval=0)
    places = await g.search("  Sønderborg  ")
    assert places == [{"name": "Sønderborg, Denmark", "lat": 54.909, "lon": 9.792, "bbox": [54.88, 54.95, 9.74, 9.86]}]
    assert await g.search("sønderborg") == places
    assert [q for q, _ in fetch.calls] == ["Sønderborg"]


async def test_keeps_requests_a_second_apart():
    fetch = FakeFetch()
    g = Geocoder(fetch, min_interval=0.2)
    await g.search("a")
    await g.search("b")
    assert fetch.calls[1][1] - fetch.calls[0][1] >= 0.19


async def test_empty_query_asks_nobody():
    fetch = FakeFetch()
    assert await Geocoder(fetch).search("   ") == []
    assert fetch.calls == []


async def test_odd_answer_gives_no_places():
    assert await Geocoder(FakeFetch(answer={"error": "x"}), min_interval=0).search("x") == []


@pytest.fixture
def client(hub):
    def make(fetch):
        return TestClient(create_app(hub, allowed_origins=local_origins(8765), geocoder=Geocoder(fetch, min_interval=0)))
    return make


def test_endpoint(client):
    with client(FakeFetch()) as c:
        r = c.get("/api/geocode", params={"q": "Sønderborg"})
        assert r.status_code == 200
        assert r.json()["results"][0]["name"] == "Sønderborg, Denmark"


def test_endpoint_reports_offline(client):
    with client(FakeFetch(error=GeocodeError("no internet connection (place search needs it)"))) as c:
        r = c.get("/api/geocode", params={"q": "x"})
        assert r.status_code == 503
        assert "no internet" in r.json()["detail"]


def test_endpoint_refuses_other_websites(client):
    with client(FakeFetch()) as c:
        r = c.get("/api/geocode", params={"q": "x"}, headers={"Origin": "https://evil.example"})
        assert r.status_code == 403
