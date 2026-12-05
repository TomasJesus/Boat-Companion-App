"""Place search for the map, via OpenStreetMap's Nominatim.

Nominatim usage policy: at most 1 request per second, an identifying User-Agent, cache
results, no search-as-you-type (the frontend only searches on Enter).
"""

import asyncio
import json
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import OrderedDict
from collections.abc import Callable
from typing import Any

from app import __version__

NOMINATIM_URL = "https://nominatim.openstreetmap.org/search"
USER_AGENT = f"BoatCompanion/{__version__} (desktop app, student project)"
MAX_RESULTS = 5
CACHE_SIZE = 200
TIMEOUT_S = 8.0

Fetch = Callable[[str], Any]  # query -> Nominatim's parsed JSON


class GeocodeError(Exception):
    """Plain-words reason the search failed (shown in the app)."""


def fetch_nominatim(query: str) -> Any:
    """Blocking HTTP call; run in a thread."""
    params = urllib.parse.urlencode({"q": query, "format": "jsonv2", "limit": MAX_RESULTS})
    request = urllib.request.Request(f"{NOMINATIM_URL}?{params}", headers={"User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT_S) as response:
            return json.load(response)
    except urllib.error.HTTPError as e:
        raise GeocodeError(f"search service error ({e.code})") from e
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        raise GeocodeError("no internet connection (place search needs it)") from e
    except ValueError as e:
        raise GeocodeError("unreadable answer from the search service") from e


def _place(item: Any) -> dict[str, Any] | None:
    """One Nominatim result -> {name, lat, lon, bbox: [south, north, west, east] | None}."""
    try:
        place = {"name": str(item["display_name"]), "lat": float(item["lat"]), "lon": float(item["lon"]), "bbox": None}
        box = item.get("boundingbox")
        if isinstance(box, list) and len(box) == 4:
            place["bbox"] = [float(v) for v in box]
        return place
    except (KeyError, TypeError, ValueError):
        return None


class Geocoder:
    def __init__(self, fetch: Fetch = fetch_nominatim, min_interval: float = 1.0) -> None:
        self._fetch = fetch
        self._min_interval = min_interval
        self._lock = asyncio.Lock()
        self._last = -1e9  # monotonic time of the last request
        self._cache: OrderedDict[str, list[dict[str, Any]]] = OrderedDict()

    async def search(self, query: str) -> list[dict[str, Any]]:
        q = " ".join(query.split())[:200]
        if not q:
            return []
        key = q.lower()
        if key in self._cache:
            self._cache.move_to_end(key)
            return self._cache[key]
        async with self._lock:  # one request at a time, 1 s apart
            wait = self._last + self._min_interval - time.monotonic()
            if wait > 0:
                await asyncio.sleep(wait)
            try:
                raw = await asyncio.to_thread(self._fetch, q)
            finally:
                self._last = time.monotonic()
        items = raw if isinstance(raw, list) else []
        places = [p for p in map(_place, items) if p is not None]
        self._cache[key] = places
        if len(self._cache) > CACHE_SIZE:
            self._cache.popitem(last=False)
        return places
