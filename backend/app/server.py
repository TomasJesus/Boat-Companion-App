"""The FastAPI app: REST API, the live WebSocket and the built frontend.

Listens on 127.0.0.1 only. Any web page in the browser can still reach localhost (WebSockets
have no CORS), so whatever can act on the boat must come from our own origins. No Origin
header = not a browser (tests, scripts): allowed.
"""

import asyncio
import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import Body, Depends, FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import HTMLResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from app import __version__
from app import routes_store
from app.geocode import GeocodeError, Geocoder
from app.hub import Hub, UploadBusy
from boat_link.sim import SimLink

# Vite's dev server (npm run dev) proxies to the backend from here.
VITE_DEV_PORT = 5173


def local_origins(port: int) -> set[str]:
    """The origins our own pages are served from: the backend itself and the Vite dev server."""
    origins = set()
    for p in (port, VITE_DEV_PORT):
        origins.add(f"http://127.0.0.1:{p}")
        origins.add(f"http://localhost:{p}")
    return origins


LatLon = tuple[float, float]


class RouteIn(BaseModel):
    """A route to upload: [lat, lon] points (docs/PROTOCOL.md). Checked again by the hub."""

    start: LatLon
    wp: list[LatLon]
    end: LatLon
    fence: list[LatLon]


class SimRangeIn(BaseModel):
    in_range: bool


class SimSpeedIn(BaseModel):
    time_factor: float = Field(ge=1, le=100)


def create_app(
    hub: Hub,
    *,
    allowed_origins: set[str],
    frontend_dir: Path | None = None,
    routes_dir: Path | None = None,
    geocoder: Geocoder | None = None,
) -> FastAPI:
    places = geocoder or Geocoder()

    def own_pages_only(request: Request) -> None:
        """For endpoints that act on the boat: refuse requests made by other web pages."""
        origin = request.headers.get("origin")
        if origin is not None and origin not in allowed_origins:
            hub.log.warn(f"refused {request.method} {request.url.path} from origin {origin[:100]}")
            raise HTTPException(status_code=403, detail="not from this app")

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        await hub.start()
        try:
            yield
        finally:
            await hub.stop()

    app = FastAPI(title="Boat companion app", version=__version__, lifespan=lifespan)

    @app.get("/api/status")
    def get_status() -> dict[str, Any]:
        return hub.status()

    @app.post("/api/route/upload", dependencies=[Depends(own_pages_only)])
    async def upload_route(route: RouteIn) -> dict[str, Any]:
        """Upload a route to the boat. Waits until the boat accepted or refused it.
        Progress is pushed to every browser over the WebSocket ("upload" envelopes)."""
        try:
            return await hub.upload_route(route.model_dump())
        except UploadBusy as e:
            raise HTTPException(status_code=409, detail=str(e)) from e
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e)) from e

    # ---- saved routes (GeoJSON files in the data folder) ----

    def routes_folder() -> Path:
        if routes_dir is None:
            raise HTTPException(status_code=404, detail="no routes folder")
        return routes_dir

    @app.get("/api/routes", dependencies=[Depends(own_pages_only)])
    def list_routes() -> dict[str, Any]:
        return {"routes": routes_store.list_routes(routes_folder())}

    @app.get("/api/routes/{file}", dependencies=[Depends(own_pages_only)])
    def load_route(file: str) -> dict[str, Any]:
        try:
            return routes_store.load(routes_folder(), file)
        except FileNotFoundError as e:
            raise HTTPException(status_code=404, detail="no such route") from e
        except routes_store.RouteFileError as e:
            raise HTTPException(status_code=400, detail=str(e)) from e

    @app.put("/api/routes/{name}", dependencies=[Depends(own_pages_only)])
    def save_route(name: str, data: Any = Body(...)) -> dict[str, Any]:
        """Save a route under its name (overwrites a route with the same file name)."""
        try:
            file = routes_store.save(routes_folder(), name, data)
        except routes_store.RouteFileError as e:
            raise HTTPException(status_code=400, detail=str(e)) from e
        hub.log.info(f"route saved: {file}")
        return {"file": file}

    @app.get("/api/geocode", dependencies=[Depends(own_pages_only)])
    async def geocode(q: str = "") -> dict[str, Any]:
        """Place search for the map (Nominatim, needs internet)."""
        try:
            return {"results": await places.search(q)}
        except GeocodeError as e:
            raise HTTPException(status_code=503, detail=str(e)) from e

    @app.post("/api/sim/range", dependencies=[Depends(own_pages_only)])
    def sim_range(body: SimRangeIn) -> dict[str, Any]:
        """Simulator only: move the simulated boat into / out of Bluetooth range."""
        if not isinstance(hub.link, SimLink):
            raise HTTPException(status_code=404, detail="not running the simulator")
        hub.log.info(f"simulator: boat {'in' if body.in_range else 'out of'} range (set by the user)")
        hub.link.set_in_range(body.in_range)
        return {"in_range": hub.link.in_range}

    @app.post("/api/sim/speed", dependencies=[Depends(own_pages_only)])
    def sim_speed(body: SimSpeedIn) -> dict[str, Any]:
        """Simulator only: run simulated time faster (1× … 100×)."""
        if not isinstance(hub.link, SimLink):
            raise HTTPException(status_code=404, detail="not running the simulator")
        hub.log.info(f"simulator: time x{body.time_factor:g} (set by the user)")
        hub.link.boat.time_factor = body.time_factor
        return {"time_factor": body.time_factor}

    @app.websocket("/ws")
    async def live(websocket: WebSocket) -> None:
        origin = websocket.headers.get("origin")
        if origin is not None and origin not in allowed_origins:
            hub.log.warn(f"refused a WebSocket from origin {origin[:100]}")
            await websocket.close(code=1008)  # policy violation
            return

        await websocket.accept()
        queue = hub.subscribe()
        sender = asyncio.create_task(_send_from_queue(queue, websocket))
        try:
            while True:
                text = await websocket.receive_text()
                try:
                    data = json.loads(text)
                except ValueError:
                    data = None
                reply = await hub.handle_client_message(data)
                if reply is not None:
                    # Through the same queue, so only one task ever writes to the socket.
                    queue.put_nowait(reply)
        except WebSocketDisconnect:
            pass
        finally:
            hub.unsubscribe(queue)
            sender.cancel()

    if frontend_dir is not None and (frontend_dir / "index.html").is_file():
        app.mount("/", StaticFiles(directory=frontend_dir, html=True), name="frontend")
    else:

        @app.get("/", response_class=HTMLResponse)
        def no_frontend() -> str:
            return (
                "<!DOCTYPE html><title>Boat companion app</title>"
                "<p>The backend is running, but the frontend is not built yet "
                "(<code>cd frontend &amp;&amp; npm run build</code>).</p>"
                '<p>API: <a href="/api/status">/api/status</a>, live data: WebSocket <code>/ws</code>.</p>'
            )

    return app


async def _send_from_queue(queue: asyncio.Queue[dict[str, Any]], websocket: WebSocket) -> None:
    try:
        while True:
            await websocket.send_json(await queue.get())
    except (WebSocketDisconnect, RuntimeError):
        pass  # the browser went away; the receive loop cleans up
