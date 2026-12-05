"""Stored runs: one folder per run in the data folder's runs\\ (docs/PLAN.md 3.2).

    runs\\<run id>\\run.jsonl      the run file (a verified download, or an SD import)
    runs\\<run id>\\meta.json      where it came from and how complete it is
    runs\\<run id>\\partial.json   the chunks of a download that is not complete yet
    runs\\<run id>\\<exports>      written by the export buttons

A download is only marked complete when every chunk arrived and length and CRC match.
"""

import json
import re
import time
from pathlib import Path
from typing import Any

import protocol as p
from app import run_data

MAX_IMPORT_BYTES = 50_000_000
RUN_FILE, META_FILE, PARTIAL_FILE = "run.jsonl", "meta.json", "partial.json"


class RunFileError(ValueError):
    """A run id or file that cannot be used."""


def safe_id(run_id: Any) -> str:
    """Run ids become folder names: letters, digits, - and _ only, so they stay in runs\\."""
    if not isinstance(run_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,40}", run_id):
        raise RunFileError(f"not a run id: {str(run_id)[:60]}")
    return run_id


def folder(root: Path, run_id: str) -> Path:
    return root / safe_id(run_id)


def _write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(text, encoding="utf-8", newline="\n")
    tmp.replace(path)  # never a half-written file


def _summary(text: str) -> dict[str, Any]:
    run = run_data.parse(text)
    return {**run.stats(), "lines": run.lines, "bad_lines": run.bad_lines, "closed": run.closed,
            "route": run.header.get("route") if run.header else None}


def read_meta(root: Path, run_id: str) -> dict[str, Any] | None:
    path = folder(root, run_id) / META_FILE
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def _save_meta(root: Path, run_id: str, meta: dict[str, Any]) -> dict[str, Any]:
    _write(folder(root, run_id) / META_FILE, json.dumps(meta, ensure_ascii=False, indent=1))
    return meta


# ---- downloads ----

def save_partial(root: Path, run_id: str, n: int | None, length: int | None, crc: str | None,
                 chunks: dict[int, str], boat: dict[str, Any] | None) -> dict[str, Any]:
    """Keep what arrived so far, so the download can be resumed (also after a restart)."""
    _write(folder(root, run_id) / PARTIAL_FILE,
           json.dumps({"n": n, "len": length, "crc": crc, "chunks": {str(i): d for i, d in chunks.items()}}))
    prefix = run_data.complete_prefix(chunks)
    return _save_meta(root, run_id, {
        "id": run_id, "source": "boat", "complete": False, "saved_ms": int(time.time() * 1000),
        "chunks": [len(chunks), n], "len": length, "crc": crc, "crc_ok": None, "boat": boat,
        **_summary(prefix),
    })


def load_partial(root: Path, run_id: str) -> tuple[int | None, dict[int, str]]:
    """(chunk count, chunks) of an unfinished download; (None, {}) when there is none."""
    try:
        data = json.loads((folder(root, run_id) / PARTIAL_FILE).read_text(encoding="utf-8"))
        return data.get("n"), {int(i): d for i, d in data.get("chunks", {}).items() if isinstance(d, str)}
    except (OSError, ValueError, AttributeError):
        return None, {}


def save_download(root: Path, run_id: str, text: str, n: int, crc: str, boat: dict[str, Any] | None) -> dict[str, Any]:
    """A verified download: the run file, its metadata; the partial chunks go."""
    base = folder(root, run_id)
    _write(base / RUN_FILE, text)
    (base / PARTIAL_FILE).unlink(missing_ok=True)
    return _save_meta(root, run_id, {
        "id": run_id, "source": "boat", "complete": True, "saved_ms": int(time.time() * 1000),
        "chunks": [n, n], "len": len(text.encode("utf-8")), "crc": crc, "crc_ok": True, "boat": boat,
        **_summary(text),
    })


# ---- SD card import ----

def import_sd(root: Path, file_name: str, text: str) -> dict[str, Any]:
    """Store a run file from the boat's SD card. Complete when its close record matches."""
    if len(text.encode("utf-8")) > MAX_IMPORT_BYTES:
        raise RunFileError("file too large for a run")
    run = run_data.parse(text)
    if run.header is None and not run.tel:
        raise RunFileError("no run in this file (no run header, no positions)")
    run_id = run.header.get("id") if run.header else None
    try:
        run_id = safe_id(run_id)
    except RunFileError:
        run_id = "sd_" + re.sub(r"[^A-Za-z0-9_-]", "_", Path(file_name).stem)[:30]
    old = read_meta(root, run_id)
    if old and old.get("complete") and old.get("crc") == p.crc32_hex(text):
        return {**old, "already": True}
    base = folder(root, run_id)
    _write(base / RUN_FILE, text)
    (base / PARTIAL_FILE).unlink(missing_ok=True)  # the card is the complete record
    return _save_meta(root, run_id, {
        "id": run_id, "source": "sd", "file": Path(file_name).name[:120], "complete": run.closed,
        "saved_ms": int(time.time() * 1000), "chunks": None, "len": len(text.encode("utf-8")),
        "crc": p.crc32_hex(text), "crc_ok": None, "boat": None, **_summary(text),
    })


# ---- reading ----

def list_runs(root: Path) -> list[dict[str, Any]]:
    """Every stored run's metadata, newest first."""
    out = []
    for path in root.iterdir() if root.is_dir() else []:
        if path.is_dir():
            try:
                meta = read_meta(root, path.name)
            except RunFileError:
                continue
            if meta:
                out.append(meta)
    return sorted(out, key=lambda m: m.get("start_ms") or m.get("saved_ms") or 0, reverse=True)


def run_text(root: Path, run_id: str) -> str:
    """The run file, or for an unfinished download what arrived without a gap (the newest
    action wins: a download started after an SD import of the same run is shown)."""
    base = folder(root, run_id)
    if (base / PARTIAL_FILE).is_file():
        return run_data.complete_prefix(load_partial(root, run_id)[1])
    if (base / RUN_FILE).is_file():
        return (base / RUN_FILE).read_text(encoding="utf-8", errors="replace")
    if not (base / META_FILE).is_file():
        raise FileNotFoundError(run_id)
    return ""


def load(root: Path, run_id: str) -> dict[str, Any]:
    meta = read_meta(root, run_id)
    if meta is None:
        raise FileNotFoundError(run_id)
    return {"meta": meta, **run_data.review(run_data.parse(run_text(root, run_id)))}
