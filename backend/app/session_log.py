"""Session log file: everything to and from the boat, for later analysis and the report.

One file per backend start in <data folder>/logs, named log_YYMMDD_hhmmss.txt (local start
time, so it is easy to find). `#` header lines first, then one line per event:

    <PC time, UTC ISO 8601>  TAB  <sample label>  TAB  <kind>  TAB  <text>

Kinds:
    RX     a line from the boat, exactly as received
    TX     a line sent to the boat, exactly as sent
    INFO   link and app events (connected, disconnected, started ...)
    WARN   problems: bad lines from the boat, failed sends, bad browser messages
    NOTE   a note typed by the user
    LABEL  the sample label was set (the user's statement, never sent to the boat)

Every line is flushed at once, so nothing is lost if the program or the PC crashes.
Display / record only: nothing here computes or judges sensor data.
"""

import datetime
from pathlib import Path
from typing import TextIO

from app import __version__

RX = "RX"
TX = "TX"
INFO = "INFO"
WARN = "WARN"
NOTE = "NOTE"
LABEL = "LABEL"

DEFAULT_LABEL = "unlabelled"


def utc_stamp(when: datetime.datetime | None = None) -> str:
    """UTC time as ISO 8601 with milliseconds, e.g. 2026-12-04T16:05:01.123Z."""
    when = when or datetime.datetime.now(datetime.timezone.utc)
    return when.astimezone(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


class SessionLog:
    def __init__(self, folder: Path, *, link_kind: str, link_description: str, proto: str) -> None:
        self.label = DEFAULT_LABEL
        self.error: str | None = None
        self._f: TextIO | None = None

        start_local = datetime.datetime.now()
        self.path = self._free_name(folder, start_local.strftime("log_%y%m%d_%H%M%S"))
        try:
            folder.mkdir(parents=True, exist_ok=True)
            self._f = open(self.path, "x", encoding="utf-8", newline="\n")
        except OSError as e:
            self.error = str(e)
            return

        for line in (
            "# Boat companion app: session log",
            f"# started {utc_stamp()} (local {start_local.strftime('%Y-%m-%d %H:%M:%S')}),"
            f" app {__version__}, protocol {proto}",
            f"# link: {link_kind} ({link_description})"
            + ("  <-- SIMULATED BOAT, not real data" if link_kind == "sim" else ""),
            "# columns (tab separated): pc_time_utc, sample_label, kind, text",
            "# kinds: RX line from the boat (unchanged), TX line sent to the boat (unchanged),",
            "#        INFO events, WARN problems, NOTE user note, LABEL sample label set",
        ):
            self._f.write(line + "\n")
        self._f.flush()

    @staticmethod
    def _free_name(folder: Path, stem: str) -> Path:
        """log_X.txt, or log_X_2.txt ... if two sessions start within the same second."""
        path = folder / f"{stem}.txt"
        n = 2
        while path.exists():
            path = folder / f"{stem}_{n}.txt"
            n += 1
        return path

    @property
    def ok(self) -> bool:
        return self._f is not None

    def write(self, kind: str, text: str) -> None:
        if self._f is None:
            return
        # A line from the boat cannot contain a newline (it was split on them) and valid JSON
        # has no raw tabs; this only changes broken lines, so the columns stay intact.
        clean = text.replace("\t", " ").replace("\r", " ").replace("\n", " ")
        try:
            self._f.write(f"{utc_stamp()}\t{self.label}\t{kind}\t{clean}\n")
            self._f.flush()
        except OSError as e:
            self.error = str(e)
            self._f = None

    def rx(self, line: str) -> None:
        self.write(RX, line)

    def tx(self, line: str) -> None:
        self.write(TX, line)

    def info(self, text: str) -> None:
        self.write(INFO, text)

    def warn(self, text: str) -> None:
        self.write(WARN, text)

    def note(self, text: str) -> None:
        self.write(NOTE, text)

    def set_label(self, label: str) -> None:
        self.label = label.replace("\t", " ").strip() or DEFAULT_LABEL
        self.write(LABEL, self.label)

    def close(self) -> None:
        if self._f is not None:
            self.info("log closed")
            self._f.close()
            self._f = None
