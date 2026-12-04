"""The data folder: where routes, runs and session logs are kept (docs/PLAN.md section 3.2).

Default: Documents\\BoatCompanion\\ (platformdirs finds Documents, also when OneDrive has moved
it). `--data-dir` overrides it; tests always pass a temporary folder.
"""

from dataclasses import dataclass
from pathlib import Path

import platformdirs

APP_FOLDER = "BoatCompanion"


@dataclass(frozen=True)
class DataPaths:
    root: Path
    routes: Path
    runs: Path
    logs: Path


def default_root() -> Path:
    return Path(platformdirs.user_documents_dir()) / APP_FOLDER


def prepare(root: Path | None = None) -> DataPaths:
    """Return the data folder layout, creating the folders if needed."""
    root = Path(root) if root is not None else default_root()
    paths = DataPaths(root=root, routes=root / "routes", runs=root / "runs", logs=root / "logs")
    for folder in (paths.root, paths.routes, paths.runs, paths.logs):
        folder.mkdir(parents=True, exist_ok=True)
    return paths
