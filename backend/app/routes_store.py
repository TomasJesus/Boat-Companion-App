"""Saved routes: one GeoJSON file per route in the data folder's routes\\ (docs/PLAN.md 5).

The backend only stores and lists the files. It does not check the route's geometry: that is
the route editor's job (frontend) and, for an upload, the boat's own decision.
"""

import json
import re
from pathlib import Path
from typing import Any

SUFFIX = ".geojson"
MAX_NAME = 60  # characters of the file name, without the suffix
MAX_FILE_BYTES = 1_000_000  # a route is a few kB; anything this big is a mistake


class RouteFileError(ValueError):
    """A route name or file that cannot be used."""


def file_name(name: str) -> str:
    """A safe file name for a route name: letters, digits, space, - and _ only.

    Everything else becomes "_", so a name can never point outside the routes folder.
    """
    safe = re.sub(r"[^A-Za-z0-9 _-]", "_", name.strip())[:MAX_NAME].strip()
    if not safe or set(safe) <= {"_", " "}:
        raise RouteFileError("the route needs a name with at least one letter or digit")
    return safe + SUFFIX


def _path(folder: Path, file: str) -> Path:
    """The path of a stored route file; refuses anything but a plain file name we made."""
    if not file.endswith(SUFFIX) or file_name(file[: -len(SUFFIX)]) != file:
        raise RouteFileError(f"not a route file name: {file[:80]}")
    return folder / file


def _check_geojson(data: Any) -> None:
    if not isinstance(data, dict) or data.get("type") != "FeatureCollection" or not isinstance(data.get("features"), list):
        raise RouteFileError("a route file must be a GeoJSON FeatureCollection")


def save(folder: Path, name: str, data: Any) -> str:
    """Save (or overwrite) a route. Returns the file name."""
    _check_geojson(data)
    text = json.dumps(data, ensure_ascii=False, indent=1)
    if len(text.encode("utf-8")) > MAX_FILE_BYTES:
        raise RouteFileError("route file too large")
    file = file_name(name)
    path = folder / file
    tmp = path.with_suffix(".tmp")
    tmp.write_text(text, encoding="utf-8")
    tmp.replace(path)  # never leaves a half-written file behind
    return file


def load(folder: Path, file: str) -> dict[str, Any]:
    path = _path(folder, file)
    if not path.is_file():
        raise FileNotFoundError(file)
    if path.stat().st_size > MAX_FILE_BYTES:
        raise RouteFileError("route file too large")
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (ValueError, UnicodeDecodeError) as e:
        raise RouteFileError(f"not a readable route file: {e}") from e
    _check_geojson(data)
    return data


def list_routes(folder: Path) -> list[dict[str, Any]]:
    """Every readable route file, newest first: file, name, modified (ms), draft."""
    found = []
    for path in folder.glob("*" + SUFFIX):
        entry: dict[str, Any] = {"file": path.name, "name": path.stem,
                                 "modified_ms": int(path.stat().st_mtime * 1000), "draft": None}
        try:
            props = load(folder, path.name).get("properties") or {}
            if isinstance(props.get("name"), str):
                entry["name"] = props["name"]
            if isinstance(props.get("draft"), bool):
                entry["draft"] = props["draft"]
        except (RouteFileError, FileNotFoundError, OSError):
            entry["unreadable"] = True  # listed anyway, so the user sees the file exists
        found.append(entry)
    return sorted(found, key=lambda e: e["modified_ms"], reverse=True)
