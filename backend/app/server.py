"""The FastAPI app: REST API, the live WebSocket and the built frontend.

Listens on 127.0.0.1 only. Any web page in the browser can still reach localhost (WebSockets
have no CORS), so whatever can act on the boat must come from our own origins. No Origin
header = not a browser (tests, scripts): allowed.
"""

import asyncio
import json
import os
import subprocess
import sys
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from fastapi import Body, Depends, FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import HTMLResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from app import __version__
from app import routes_store, run_data, run_export, runs_store
from app.geocode import GeocodeError, Geocoder
from app.hub import DownloadBusy, Hub, UploadBusy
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


def origin_ok(origin: str | None, host: str | None, allowed: set[str], same_site: bool) -> bool:
    """No Origin (scripts, tests), one of our local pages, or (online demo) the page's own site."""
    if origin is None or origin in allowed:
        return True
    return same_site and host is not None and urlsplit(origin).netloc == host


LatLon = tuple[float, float]


class RouteIn(BaseModel):
    """A route to upload: [lat, lon] points (docs/PROTOCOL.md). Checked again by the hub."""

    start: LatLon
    wp: list[LatLon]
    end: LatLon
    fence: list[LatLon]


def open_in_file_manager(path: Path) -> None:
    """Show a folder in Explorer (Finder, the file manager): the user's own files."""
    if sys.platform == "win32":
        os.startfile(path)  # noqa: S606 - a folder we made, opened for the user
    else:
        subprocess.Popen(["open" if sys.platform == "darwin" else "xdg-open", str(path)])


def attachment(text: str, file_name: str, media_type: str) -> Response:
    return Response(text.encode("utf-8"), media_type=media_type + "; charset=utf-8",
                    headers={"Content-Disposition": f'attachment; filename="{file_name}"'})


class SimRangeIn(BaseModel):
    in_range: bool


class SimSpeedIn(BaseModel):
    time_factor: float = Field(ge=1, le=100)


class SimBoatIn(BaseModel):
    """Simulator: take the GPS fix or the SD card away (either or both)."""
    gps: bool | None = None
    sd: bool | None = None


def create_app(
    hub: Hub,
    *,
    allowed_origins: set[str],
    frontend_dir: Path | None = None,
    routes_dir: Path | None = None,
    runs_dir: Path | None = None,
    geocoder: Geocoder | None = None,
    open_folder: Callable[[Path], None] | None = open_in_file_manager,
    same_site: bool = False,
    max_import_bytes: int = runs_store.MAX_IMPORT_BYTES,
) -> FastAPI:
    """same_site (online demo): also accept pages from the site's own address, whatever it is.
    open_folder None: no "open folder" (a server has no one at its screen)."""
    places = geocoder or Geocoder()

    def own_pages_only(request: Request) -> None:
        """For endpoints that act on the boat: refuse requests made by other web pages."""
        origin = request.headers.get("origin")
        if not origin_ok(origin, request.headers.get("host"), allowed_origins, same_site):
            hub.log.warn(f"refused {request.method} {request.url.path} from origin {(origin or '')[:100]}")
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

    # ---- runs (downloaded from the boat or imported from its SD card) ----

    def runs_folder() -> Path:
        if runs_dir is None:
            raise HTTPException(status_code=404, detail="no runs folder")
        return runs_dir

    def run_or_404(run_id: str) -> tuple[Path, str]:
        try:
            base = runs_store.folder(runs_folder(), run_id)
            return base, runs_store.run_text(runs_folder(), run_id)
        except runs_store.RunFileError as e:
            raise HTTPException(status_code=400, detail=str(e)) from e
        except FileNotFoundError as e:
            raise HTTPException(status_code=404, detail="no such run") from e

    @app.get("/api/runs", dependencies=[Depends(own_pages_only)])
    def list_runs() -> dict[str, Any]:
        return {"runs": runs_store.list_runs(runs_folder())}

    @app.get("/api/runs/{run_id}", dependencies=[Depends(own_pages_only)])
    def load_run(run_id: str) -> dict[str, Any]:
        run_or_404(run_id)
        return runs_store.load(runs_folder(), run_id)

    @app.post("/api/runs/{run_id}/download", dependencies=[Depends(own_pages_only)])
    async def download_run(run_id: str) -> dict[str, Any]:
        """Download (or resume) a run from the boat. Progress goes out as "download" envelopes."""
        try:
            return await hub.download_run(run_id, runs_folder())
        except DownloadBusy as e:
            raise HTTPException(status_code=409, detail=str(e)) from e
        except runs_store.RunFileError as e:
            raise HTTPException(status_code=400, detail=str(e)) from e

    @app.post("/api/runs/import", dependencies=[Depends(own_pages_only)])
    async def import_run(request: Request, name: str = "run.jsonl") -> dict[str, Any]:
        """A run file from the boat's SD card (the raw file as the request body)."""
        body = await request.body()
        if len(body) > max_import_bytes:
            raise HTTPException(status_code=413, detail="file too large for a run")
        try:
            meta = runs_store.import_sd(runs_folder(), name, body.decode("utf-8", errors="replace"))
        except runs_store.RunFileError as e:
            raise HTTPException(status_code=400, detail=str(e)) from e
        hub.log.info(f"run imported from the SD card: {meta['id']} ({name[:80]})")
        return meta

    @app.get("/api/runs/{run_id}/export/{kind}", dependencies=[Depends(own_pages_only)])
    def export_run(run_id: str, kind: str) -> Response:
        """Writes the export into the run's folder and returns it as a download."""
        if kind not in run_export.EXPORTS:
            raise HTTPException(status_code=404, detail="no such export")
        base, text = run_or_404(run_id)
        name, media = run_export.EXPORTS[kind]
        out = run_export.export(kind, run_id, run_data.parse(text))
        file_name = name.format(id=run_id)
        try:
            (base / file_name).write_text(out, encoding="utf-8", newline="\n")
        except OSError as e:
            hub.log.warn(f"export not saved in the run folder: {e}")
        return attachment(out, file_name, media)

    @app.post("/api/runs/{run_id}/open", dependencies=[Depends(own_pages_only)])
    def open_run_folder(run_id: str) -> dict[str, Any]:
        base, _ = run_or_404(run_id)
        if open_folder is None:
            raise HTTPException(status_code=404, detail="not available in the online demo")
        open_folder(base)
        return {"folder": str(base)}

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

    @app.post("/api/sim/boat", dependencies=[Depends(own_pages_only)])
    def sim_boat(body: SimBoatIn) -> dict[str, Any]:
        """Simulator only: GPS fix and SD card of the simulated boat (to test refusals)."""
        if not isinstance(hub.link, SimLink):
            raise HTTPException(status_code=404, detail="not running the simulator")
        boat = hub.link.boat
        if body.gps is not None:
            hub.log.info(f"simulator: GPS fix {'on' if body.gps else 'off'} (set by the user)")
            boat.set_gps(body.gps)
        if body.sd is not None:
            hub.log.info(f"simulator: SD card {'in' if body.sd else 'removed'} (set by the user)")
            boat.set_sd(body.sd)
        return {"gps": boat.gps, "sd": boat.sd_ok}

    @app.get("/api/sim/sd/{run_id}", dependencies=[Depends(own_pages_only)])
    def sim_sd_file(run_id: str) -> Response:
        """Simulator only: the simulated boat's SD card file of a run (to test the SD import)."""
        if not isinstance(hub.link, SimLink):
            raise HTTPException(status_code=404, detail="not running the simulator")
        run = next((r for r in hub.link.boat.runs if r.id == run_id), None)
        if run is None:
            raise HTTPException(status_code=404, detail="no such run on the simulated boat")
        return attachment(run.text(), f"{run.id}.jsonl", "application/x-ndjson")

    @app.websocket("/ws")
    async def live(websocket: WebSocket) -> None:
        origin = websocket.headers.get("origin")
        if not origin_ok(origin, websocket.headers.get("host"), allowed_origins, same_site):
            hub.log.warn(f"refused a WebSocket from origin {(origin or '')[:100]}")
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
