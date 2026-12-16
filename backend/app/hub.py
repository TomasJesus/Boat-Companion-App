"""The hub joins the boat link, the session log and the browser connections.

- Every line to and from the boat goes into the session log, unchanged, the moment it passes.
- Every boat message and link event is forwarded to every connected browser.
- Commands from a browser get a command id here and go to the boat.
- E-stop: sent again every ESTOP_RESEND seconds (same id) until the boat confirms it, also
  across link drops; while the link is down the browsers are told it cannot reach the boat.
- Route upload: route_begin, the chunks, route_end, each one waiting for its ack.
- Run download: run_get, then the boat's chunks until run_end. Chunks go into the session log
  but not to the browsers (a "download" envelope reports progress). Complete only when every
  chunk arrived and length and CRC match; otherwise the chunks are kept for a resume.
- Session (PROTOCOL.md section 4): on every connect the hub sends hello, answers the boat's
  challenge with auth (the built-in key) and sends the PC's time. Nothing else is sent on its
  own; the only command re-sent after a reconnect is an E-stop the user already pressed and
  the boat has not confirmed yet. Nothing is ever armed or started except by a user action.
- The link is (re)connected automatically.

Browser <-> backend messages ("envelopes", JSON objects with a "kind") are NOT the boat
protocol; they carry it. Backend -> browser:

    status      snapshot on connect: link (+ since_ms), log file, sample label, last hello /
                telemetry / boat settings (b_cfg) / motor test, E-stop, upload, sensor = [msg, …] (the latest sensor messages,
                replayed by the page in order: state, calibration, samples, …),
                boat_runs (the boat's last list of runs), download, session
    rx          a boat message:      pc_ms, line (unchanged), msg
    bad_rx      an unusable line:    pc_ms, line, problem
    tx          a line sent:         pc_ms, line, msg
    link        link up / down:      pc_ms, connected, text
    link_error  a link problem:      pc_ms, text
    estop       E-stop progress:     pc_ms, state, id, attempts, since_ms
                state: idle | sending | unreachable | confirmed
    upload      route upload:        pc_ms, route, state, done, total, why
                state: sending | ok | refused | failed
    boat_route  after an upload ok:  pc_ms, route = {id, start, wp, end, fence} as stored
                (the route this backend last put on the boat; "tel" says which id the
                boat really holds)
    download    run download:        pc_ms, run, state, got, total, why
                state: sending | complete | incomplete | refused | failed
    session     session setup:       pc_ms, state, why
                state: none (no link) | starting | ready | failed (why: no answer, key refused…)
    boat_runs   the boat's run list: pc_ms, runs (all parts of the boat's "runs" answer)
    note        a user note:         pc_ms, text
    label       sample label set:    pc_ms, text
    cmd_sent    to the sender only:  ref (the browser's own reference), id, t
    cmd_failed  to the sender only:  ref, t, why
    error       to the sender only:  why (the browser sent something unusable)

Browser -> backend:

    cmd    t (a command from BROWSER_COMMANDS), optional ref, optional args (the command's
           fields, p.COMMAND_FIELDS; b_set: whole numbers for names in the boat's b_cfg;
           anything else is dropped)
    note   text  (written to the log as NOTE)
    label  text  (sample label, written to the log; never sent to the boat)

Route uploads and run downloads come in over REST (server.py): they return one final result.
"""

import asyncio
import json
import time
from collections import deque
from collections.abc import Callable
from pathlib import Path
from typing import Any

import protocol as p
from app import __version__, runs_store
from app.session_log import SessionLog
from boat_link import (
    BoatLink,
    LinkBadLine,
    LinkConnected,
    LinkDisconnected,
    LinkError,
    LinkEvent,
    LinkMessage,
)

# Commands a browser may send directly. Route upload is done by the backend itself.
# hello / auth / time belong to the session the hub opens itself.
BROWSER_COMMANDS = frozenset({p.PING, p.ARM, p.START, p.DISARM, p.ESTOP, p.RUNS, p.B_SET,
                              p.M_TEST}) | p.SENSOR_COMMANDS
DOWNLOAD_IDLE = 5.0  # seconds without a chunk: the download stops (resume later)
DOWNLOAD_REPORT_EVERY = 25  # chunks between progress envelopes
RECENT_SAMPLES = 50  # final test results kept for a page that (re)connects
SESSION_RETRY = 3.0  # seconds before trying the session setup again (no answer)

ESTOP_RESEND = 0.5  # seconds between E-stop sends until the boat confirms
ACK_TIMEOUT = 2.0  # seconds to wait for the ack of one upload command
UPLOAD_ATTEMPTS = 3  # sends of one upload command (same id) before giving up
REPORT_EVERY = 15  # report every 15th failed connect attempt (~30 s at the default delay)

# E-stop states shown to the user.
ESTOP_IDLE = "idle"
ESTOP_SENDING = "sending"  # sent, not confirmed yet
ESTOP_UNREACHABLE = "unreachable"  # pressed, but the link is down: it cannot reach the boat
ESTOP_CONFIRMED = "confirmed"  # the boat acknowledged it
ESTOP_PENDING = (ESTOP_SENDING, ESTOP_UNREACHABLE)

# Envelopes waiting for one slow browser. When full, new envelopes for it are dropped (and
# logged); its page will show the data as stale. Nothing is lost from the session log.
CLIENT_QUEUE_SIZE = 1000

Envelope = dict[str, Any]


class CommandError(Exception):
    """A command could not be sent or got no answer: not allowed, link down, no ack."""


class UploadBusy(CommandError):
    """Another route upload is still running."""


class DownloadBusy(CommandError):
    """Another run download is still running."""


class _Download:
    """A run download in progress: the chunks so far, the boat's run_end once it came."""

    def __init__(self, run: str, n: int | None, chunks: dict[int, str]) -> None:
        self.run = run
        self.n = n
        self.chunks = chunks
        self.end: dict[str, Any] | None = None
        self.lost = False  # the link dropped
        self.got_new = False  # a chunk arrived in this attempt
        self.wake = asyncio.Event()


class Hub:
    def __init__(
        self,
        link: BoatLink,
        log: SessionLog,
        *,
        data_root: Path | None = None,
        reconnect_delay: float = 2.0,
        ack_timeout: float = ACK_TIMEOUT,
        estop_resend: float = ESTOP_RESEND,
        download_idle: float = DOWNLOAD_IDLE,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self.link = link
        self.log = log
        self.demo = False  # online demo (python -m app --demo): the top bar says so
        self.data_root = data_root
        self.reconnect_delay = reconnect_delay
        self.ack_timeout = ack_timeout
        self.estop_resend = estop_resend
        self.download_idle = download_idle
        self._clock = clock

        self._clients: set[asyncio.Queue[Envelope]] = set()
        self._next_id = 1
        self._ack_waiters: dict[int, asyncio.Future[dict[str, Any]]] = {}
        self._last_hello: dict[str, Any] | None = None
        self._last_tel: dict[str, Any] | None = None
        self._last_tel_pc_ms: int | None = None
        self._boat_cfg: dict[str, Any] | None = None  # the boat's settings (b_cfg), this connection
        self._motor_test = "off"  # the boat's last m_test event (left / right / off)
        self._overflow_warned = False
        self._link_since_ms: int | None = None
        self._boat_runs: list[dict[str, Any]] | None = None
        self._runs_parts: dict[int, list[dict[str, Any]]] = {}  # parts of a "runs" answer so far
        self._session: dict[str, Any] = {"state": "none", "why": None}
        self._session_task: asyncio.Task[None] | None = None
        self._hello_wait: asyncio.Future[dict[str, Any]] | None = None
        self._download_lock = asyncio.Lock()
        self._dl: _Download | None = None
        self._last_download: dict[str, Any] | None = None
        # The latest sensor messages, for a page that (re)connects (status "sensor").
        self._sensor_last: dict[str, dict[str, Any]] = {}  # by type: sensor, cal, reading
        self._calpts: dict[tuple[Any, Any, Any], dict[str, Any]] = {}
        self._samples: deque[dict[str, Any]] = deque(maxlen=RECENT_SAMPLES)  # final answers
        self._sruns: list[dict[str, Any]] = []  # the current (or last) test's runs

        self._estop: dict[str, Any] = {"state": ESTOP_IDLE, "id": None, "attempts": 0, "since_ms": None}
        self._estop_wake = asyncio.Event()
        self._estop_task: asyncio.Task[None] | None = None

        self._upload_lock = asyncio.Lock()
        self._last_upload: dict[str, Any] | None = None
        # The route this backend last uploaded successfully (id + points, as sent). The boat's
        # telemetry says which route id it really holds; the browser compares the two.
        self._boat_route: dict[str, Any] | None = None

        self._link_down = asyncio.Event()
        self._task: asyncio.Task[None] | None = None
        link.add_listener(self._on_link_event)

    # ---- lifecycle ----

    async def start(self) -> None:
        self.log.info(f"backend started, link {self.link.kind}: {self.link.description}")
        await self.link.startup()
        self._task = asyncio.create_task(self._keep_connected(), name="keep-connected")

    async def stop(self) -> None:
        for task in (self._task, self._estop_task, self._session_task):
            if task is not None:
                task.cancel()
                try:
                    await task
                except asyncio.CancelledError:
                    pass
        self._task = self._estop_task = self._session_task = None
        await self.link.shutdown()
        self.log.info("backend stopped")
        self.log.close()

    async def _keep_connected(self) -> None:
        """Connect, wait until the link drops, wait a little, connect again. Forever.

        Failed attempts are reported the first time and then every REPORT_EVERY attempts,
        so a long time out of range does not fill the log with identical lines.
        """
        failures = 0
        while True:
            if not self.link.connected:
                try:
                    await self.link.connect()
                    failures = 0
                except Exception as e:  # a failed connect is reported, then retried
                    failures += 1
                    if failures == 1:
                        self._on_link_event(LinkError(f"connect failed: {e}"))
                    elif failures % REPORT_EVERY == 0:
                        self._on_link_event(LinkError(f"still cannot connect after {failures} attempts: {e}"))
            if self.link.connected:
                self._link_down.clear()
                await self._link_down.wait()
            await asyncio.sleep(self.reconnect_delay)

    # ---- browsers ----

    def subscribe(self) -> asyncio.Queue[Envelope]:
        """A new browser connection. Its queue starts with a status snapshot."""
        queue: asyncio.Queue[Envelope] = asyncio.Queue(maxsize=CLIENT_QUEUE_SIZE)
        queue.put_nowait({"kind": "status", **self.status()})
        self._clients.add(queue)
        return queue

    def unsubscribe(self, queue: asyncio.Queue[Envelope]) -> None:
        self._clients.discard(queue)

    def status(self) -> dict[str, Any]:
        return {
            "app": __version__,
            "demo": self.demo,
            "proto": p.PROTO,
            "link": {
                "kind": self.link.kind,
                "description": self.link.description,
                "connected": self.link.connected,
                "since_ms": self._link_since_ms,
                **self.link.status_extra(),
            },
            "data_dir": str(self.data_root) if self.data_root else None,
            "log_file": str(self.log.path) if self.log.ok else None,
            "log_error": self.log.error,
            "label": self.log.label,
            "boat": {
                "hello": self._last_hello,
                "tel": self._last_tel,
                "tel_pc_ms": self._last_tel_pc_ms,
                "cfg": self._boat_cfg,
                "m_test": self._motor_test,
            },
            "estop": dict(self._estop),
            "upload": self._last_upload,
            "boat_route": self._boat_route,
            "sensor": self._sensor_replay(),
            "boat_runs": self._boat_runs,
            "download": self._last_download,
            "session": dict(self._session),
        }

    def _sensor_replay(self) -> list[dict[str, Any]]:
        """The sensor picture in the order the page should apply it."""
        msgs = [self._sensor_last[t] for t in (p.SENSOR, p.CAL) if t in self._sensor_last]
        msgs += list(self._calpts.values()) + list(self._samples) + self._sruns
        msgs += [self._sensor_last[p.READING]] if p.READING in self._sensor_last else []
        return msgs

    async def handle_client_message(self, data: Any) -> Envelope | None:
        """One message from a browser. Returns the reply for that browser only (or None)."""
        if not isinstance(data, dict) or not isinstance(data.get("kind"), str):
            self.log.warn(f"unusable message from the browser: {str(data)[:200]}")
            return {"kind": "error", "why": "expected a JSON object with a 'kind'"}

        kind = data["kind"]
        if kind == "cmd":
            t = data.get("t")
            ref = data.get("ref")
            args = data.get("args")
            try:
                msg = await self.send_command(t, args if isinstance(args, dict) else None)
            except CommandError as e:
                return {"kind": "cmd_failed", "ref": ref, "t": t, "why": str(e)}
            return {"kind": "cmd_sent", "ref": ref, "id": msg["id"], "t": t}
        if kind == "note":
            text = str(data.get("text", "")).strip()[:500]
            if text:
                self.log.note(text)
                self._broadcast({"kind": "note", "pc_ms": self._pc_ms(), "text": text})
            return None
        if kind == "label":
            self.log.set_label(str(data.get("text", ""))[:80])
            self._broadcast({"kind": "label", "pc_ms": self._pc_ms(), "text": self.log.label})
            return None

        self.log.warn(f"unknown message kind from the browser: {kind[:50]}")
        return {"kind": "error", "why": f"unknown kind '{kind[:50]}'"}

    # ---- commands ----

    async def send_command(self, t: Any, args: dict[str, Any] | None = None) -> dict[str, Any]:
        """Send one command from BROWSER_COMMANDS to the boat with a new id.

        Only the command's own fields are passed on; the boat checks their values.
        E-stop is special: it is never refused here, even with the link down (see estop()).
        """
        if t not in BROWSER_COMMANDS:
            raise CommandError(f"not a command: {str(t)[:50]}")
        if t == p.ESTOP:
            return {"t": p.ESTOP, "id": self.estop()}
        if t == p.B_SET:
            fields = self._setting_fields(args or {})
        else:
            allowed = p.COMMAND_FIELDS.get(t, frozenset())
            fields = {k: v for k, v in (args or {}).items() if k in allowed}
        msg = self._new_command(t, **fields)
        await self._transmit(msg)
        return msg

    def _setting_fields(self, args: dict[str, Any]) -> dict[str, int]:
        """b_set: only settings the boat reported, whole numbers only; the boat checks ranges."""
        known = self._boat_cfg.get("set") if self._boat_cfg else None
        if not isinstance(known, dict):
            raise CommandError("the boat has no settings")
        fields = {k: v for k, v in args.items()
                  if k in known and isinstance(v, int) and not isinstance(v, bool)}
        if not fields:
            raise CommandError("no known boat setting with a whole number")
        return fields

    def _new_command(self, t: str, **fields: Any) -> dict[str, Any]:
        msg = {"t": t, "id": self._next_id, **fields}
        self._next_id += 1
        return msg

    async def _transmit(self, msg: dict[str, Any]) -> None:
        """Log, then send one message. Re-sending the same message sends the same id."""
        if not self.link.connected:
            raise CommandError("the boat is not connected")
        line = p.encode(msg)
        self.log.tx(line)  # logged before sending, so it can never appear after the answer
        try:
            await self.link.send_line(line)
        except (ConnectionError, OSError) as e:
            self.log.warn(f"send failed: {e}")
            raise CommandError(f"send failed: {e}") from e
        self._broadcast({"kind": "tx", "pc_ms": self._pc_ms(), "line": line, "msg": msg})

    async def _request(self, msg: dict[str, Any]) -> dict[str, Any]:
        """Send a command and wait for its ack, re-sending it (same id) when no ack comes."""
        future: asyncio.Future[dict[str, Any]] = asyncio.get_running_loop().create_future()
        self._ack_waiters[msg["id"]] = future
        try:
            for _ in range(UPLOAD_ATTEMPTS):
                await self._transmit(msg)
                try:
                    return await asyncio.wait_for(asyncio.shield(future), self.ack_timeout)
                except TimeoutError:
                    continue
            raise CommandError(f"no answer from the boat to '{msg['t']}'")
        finally:
            self._ack_waiters.pop(msg["id"], None)

    # ---- session (PROTOCOL.md section 4) ----

    async def _open_session(self) -> None:
        """hello, auth (when the boat has a key), time. Tried again while the boat does not
        answer; a refused key or another protocol version is final for this connection."""
        while self.link.connected:
            self._set_session("starting")
            try:
                self._hello_wait = asyncio.get_running_loop().create_future()
                await self._request(self._new_command(p.HELLO))
                hello = await asyncio.wait_for(asyncio.shield(self._hello_wait), self.ack_timeout)
                if hello.get("proto") != p.PROTO:
                    self._set_session("failed", f"the boat speaks protocol {hello.get('proto')}, the app {p.PROTO}")
                    return
                if hello.get("key"):
                    nonce = hello.get("nonce")
                    if not isinstance(nonce, str):
                        self._set_session("failed", "the boat sent no challenge")
                        return
                    ack = await self._request(self._new_command(p.AUTH, mac=p.auth_mac(nonce)))
                    if not ack.get("ok"):
                        self._set_session("failed", f"the boat refused our key ({ack.get('why')})")
                        return
                await self._request(self._new_command(p.TIME, utc=self._pc_ms()))
                self._set_session("ready")
                return
            except (CommandError, TimeoutError) as e:
                self._set_session("failed", str(e) or "no hello from the boat")
            finally:
                self._hello_wait = None
            await asyncio.sleep(SESSION_RETRY)

    def _set_session(self, state: str, why: str | None = None) -> None:
        if self._session == {"state": state, "why": why}:
            return
        self._session = {"state": state, "why": why}
        if state in ("ready", "failed"):
            self.log.info(f"session: {state}" + (f" ({why})" if why else ""))
        self._broadcast({"kind": "session", "pc_ms": self._pc_ms(), **self._session})

    # ---- E-stop ----

    def estop(self) -> int:
        """The user pressed E-STOP. Returns the E-stop's command id.

        Pressing again while it is still unconfirmed sends it again at once (same id).
        After a confirmed E-stop, a new press is a new E-stop with a new id.
        """
        if self._estop["state"] in ESTOP_PENDING:
            self._estop_wake.set()
            return self._estop["id"]
        cmd_id = self._new_command(p.ESTOP)["id"]
        self.log.info(f"E-STOP pressed (id {cmd_id})")
        self._set_estop(ESTOP_SENDING, cmd_id=cmd_id, attempts=0, since_ms=self._pc_ms())
        self._estop_task = asyncio.create_task(self._estop_loop(cmd_id), name="estop")
        return cmd_id

    async def _estop_loop(self, cmd_id: int) -> None:
        msg = {"t": p.ESTOP, "id": cmd_id}
        while self._estop["state"] in ESTOP_PENDING and self._estop["id"] == cmd_id:
            try:
                await self._transmit(msg)
                self._set_estop(ESTOP_SENDING, attempts=self._estop["attempts"] + 1)
            except CommandError:
                self._set_estop(ESTOP_UNREACHABLE)
            self._estop_wake.clear()
            try:
                await asyncio.wait_for(self._estop_wake.wait(), self.estop_resend)
            except TimeoutError:
                pass

    def _set_estop(self, state: str, **fields: Any) -> None:
        before = dict(self._estop)
        self._estop["state"] = state
        if "cmd_id" in fields:
            self._estop["id"] = fields.pop("cmd_id")
        self._estop.update(fields)
        if self._estop != before:
            self._broadcast({"kind": "estop", "pc_ms": self._pc_ms(), **self._estop})

    # ---- route upload ----

    async def upload_route(self, route: dict[str, Any]) -> dict[str, Any]:
        """Send a route to the boat: route_begin, chunks, route_end, each acknowledged.

        Returns {"ok": True, "route": id} or {"ok": False, "route": id, "why": ...}.
        The boat keeps its previous route unless route_end is accepted, so a failed upload
        never leaves a half route on the boat. Raises ValueError for a malformed route and
        UploadBusy while another upload runs.
        """
        problem = p.route_problem(route)
        if problem is not None:
            raise ValueError(problem)
        if self._upload_lock.locked():
            raise UploadBusy("another route upload is running")

        async with self._upload_lock:
            text = p.route_text(route)
            pieces = p.split_chunks(text, p.ROUTE_PIECE)
            rid = p.route_id(text)
            messages = [
                self._new_command(p.ROUTE_BEGIN, route=rid, n=len(pieces), len=len(text), crc=p.crc32_hex(text)),
                *(self._new_command(p.ROUTE_CHUNK, i=i, d=piece) for i, piece in enumerate(pieces)),
                self._new_command(p.ROUTE_END),
            ]
            self.log.info(f"route upload {rid}: {len(route['wp'])} waypoints, "
                          f"{len(route['fence'])} geofence corners, {len(pieces)} chunks")
            self._set_upload(rid, "sending", 0, len(messages))
            for done, msg in enumerate(messages):
                try:
                    ack = await self._request(msg)
                except CommandError as e:
                    return self._finish_upload(rid, "failed", done, len(messages), str(e))
                if not ack.get("ok"):
                    why = str(ack.get("why", "refused"))
                    return self._finish_upload(rid, "refused", done, len(messages), why)
                self._set_upload(rid, "sending", done + 1, len(messages))
            self._boat_route = {"id": rid, **json.loads(text)}
            self._broadcast({"kind": "boat_route", "pc_ms": self._pc_ms(), "route": self._boat_route})
            return self._finish_upload(rid, "ok", len(messages), len(messages), None)

    def _set_upload(self, rid: str, state: str, done: int, total: int, why: str | None = None) -> None:
        self._last_upload = {"route": rid, "state": state, "done": done, "total": total, "why": why}
        self._broadcast({"kind": "upload", "pc_ms": self._pc_ms(), **self._last_upload})

    def _finish_upload(self, rid: str, state: str, done: int, total: int, why: str | None) -> dict[str, Any]:
        self._set_upload(rid, state, done, total, why)
        self.log.info(f"route upload {rid}: {state}" + (f" ({why})" if why else ""))
        result: dict[str, Any] = {"ok": state == "ok", "route": rid}
        if why:
            result["why"] = why
        return result

    # ---- run download ----

    async def download_run(self, run_id: str, runs_dir: Path) -> dict[str, Any]:
        """Download one run from the boat into runs_dir, resuming a partial one.

        Returns the run's metadata plus "state" (complete / incomplete / refused / failed) and
        "why". Raises RunFileError for a bad id and DownloadBusy while another one runs.
        """
        run_id = runs_store.safe_id(run_id)
        if self._download_lock.locked():
            raise DownloadBusy("another download is running")
        async with self._download_lock:
            n, chunks = runs_store.load_partial(runs_dir, run_id)
            # A partial saved by an older version may hold damaged pieces: keep only full ones.
            chunks = {i: d for i, d in chunks.items() if len(d) == p.RUN_PIECE or (n is not None and i == n - 1)}
            dl = self._dl = _Download(run_id, n, chunks)
            start = 0
            while start in chunks:
                start += 1
            self.log.info(f"run download {run_id}: from chunk {start}" + (f" of {n}" if n else ""))
            self._set_download(dl, "sending")
            try:
                try:
                    ack = await self._request(self._new_command(p.RUN_GET, run=run_id, **{"from": start}))
                except CommandError as e:
                    return self._finish_download(dl, runs_dir, "failed", str(e))
                if not ack.get("ok"):
                    return self._finish_download(dl, runs_dir, "refused", str(ack.get("why", "refused")))
                while dl.end is None and not dl.lost:
                    dl.wake.clear()
                    try:
                        await asyncio.wait_for(dl.wake.wait(), self.download_idle)
                    except TimeoutError:
                        try:  # the boat may still be sending: ask it to stop
                            await self._transmit(self._new_command(p.RUN_STOP))
                        except CommandError:
                            pass
                        break
                return self._finish_download(dl, runs_dir, None, None)
            finally:
                self._dl = None

    def _finish_download(self, dl: _Download, runs_dir: Path, state: str | None, why: str | None) -> dict[str, Any]:
        boat = next((r for r in self._boat_runs or [] if r.get("id") == dl.run), None)
        end = dl.end
        n = end.get("n") if end else dl.n
        reset = False
        meta: dict[str, Any] | None = None
        if state is None and end and isinstance(n, int) and all(i in dl.chunks for i in range(n)):
            text = "".join(dl.chunks[i] for i in range(n))
            if len(text) == end.get("len") and p.crc32_hex(text) == end.get("crc"):
                meta = runs_store.save_download(runs_dir, dl.run, text, n, end["crc"], boat)
                state = "complete"
            elif len(text) != end.get("len"):
                del dl.chunks[n - 1]  # the others are checked to be full: the last one is short
                state, why = "incomplete", "last chunk damaged"
                reset = True
            else:
                dl.chunks = {}  # some piece is wrong and we cannot tell which: start again
                state, why = "incomplete", "checksum did not match: download it again"
                reset = True
        elif state is None:
            state = "incomplete"
            why = "link lost" if dl.lost else ("no answer from the boat" if not dl.chunks else "chunks missing")
        # Keep what arrived; nothing arrived leaves a stored copy (e.g. an SD import) alone.
        if meta is None and (dl.got_new or reset):
            meta = runs_store.save_partial(runs_dir, dl.run, n, end.get("len") if end else None,
                                           end.get("crc") if end else None, dl.chunks, boat)
        dl.n = n
        self._set_download(dl, state, why)
        self.log.info(f"run download {dl.run}: {state}" + (f" ({why})" if why else ""))
        return {**(meta or {"id": dl.run}), "state": state, "why": why}

    def _set_download(self, dl: _Download, state: str, why: str | None = None) -> None:
        self._last_download = {"run": dl.run, "state": state, "got": len(dl.chunks), "total": dl.n, "why": why}
        self._broadcast({"kind": "download", "pc_ms": self._pc_ms(), **self._last_download})

    def _on_run_chunk(self, msg: dict[str, Any]) -> None:
        dl = self._dl
        if dl is None or msg.get("run") != dl.run:
            return
        if msg["t"] == p.RUN_END:
            dl.end = msg
        else:
            i, n, d = msg.get("i"), msg.get("n"), msg.get("d")
            if not (isinstance(i, int) and isinstance(n, int) and isinstance(d, str) and 0 <= i < n):
                self.log.warn(f"unusable run chunk: {str(msg)[:120]}")
                return
            # Every piece but the last is exactly RUN_PIECE long: another length means lost bytes.
            if (i < n - 1 and len(d) != p.RUN_PIECE) or not 0 < len(d) <= p.RUN_PIECE:
                self.log.warn(f"run chunk {i} has the wrong length ({len(d)}): it is asked for again")
                return
            dl.n = n
            dl.chunks[i] = d
            dl.got_new = True
            if len(dl.chunks) % DOWNLOAD_REPORT_EVERY == 0:
                self._set_download(dl, "sending")
        dl.wake.set()

    # ---- link events ----

    def _on_link_event(self, event: LinkEvent) -> None:
        now = self._pc_ms()
        if isinstance(event, LinkMessage) and event.msg["t"] == p.RUN_CHUNK:
            self.log.rx(event.line)  # logged like every line, but not sent to the browsers
            self._on_run_chunk(event.msg)
        elif isinstance(event, LinkMessage):
            self.log.rx(event.line)
            # Forward first, then react: browsers see the boat's message before anything the
            # backend concludes from it (e.g. "E-stop confirmed" after the ack itself).
            self._broadcast({"kind": "rx", "pc_ms": now, "line": event.line, "msg": event.msg})
            self._on_boat_message(event.msg)
        elif isinstance(event, LinkBadLine):
            self.log.rx(event.line)
            self.log.warn(f"unusable line from the boat ({event.problem})")
            self._broadcast(
                {"kind": "bad_rx", "pc_ms": now, "line": event.line, "problem": event.problem}
            )
        elif isinstance(event, LinkConnected):
            self.log.info(f"connected: {event.description}")
            self._link_since_ms = now
            self._broadcast({"kind": "link", "pc_ms": now, "connected": True, "text": event.description})
            self._estop_wake.set()  # a pending E-stop goes out at once
            self._session_task = asyncio.create_task(self._open_session(), name="session")
        elif isinstance(event, LinkDisconnected):
            self.log.info(f"disconnected: {event.reason}")
            self._link_since_ms = None
            self._boat_cfg = None  # the next boat (or the same after a restart) reports its own
            self._motor_test = "off"  # the boat ends a motor test when the app disconnects
            self._link_down.set()
            if self._session_task is not None:
                self._session_task.cancel()
                self._session_task = None
            self._set_session("none")
            for future in self._ack_waiters.values():
                if not future.done():
                    future.set_exception(CommandError(f"link lost: {event.reason}"))
            self._broadcast({"kind": "link", "pc_ms": now, "connected": False, "text": event.reason})
            if self._dl is not None:
                self._dl.lost = True
                self._dl.wake.set()
            if self._estop["state"] in ESTOP_PENDING:
                self._set_estop(ESTOP_UNREACHABLE)
        elif isinstance(event, LinkError):
            self.log.warn(f"link: {event.text}")
            self._broadcast({"kind": "link_error", "pc_ms": now, "text": event.text})

    def _on_boat_message(self, msg: dict[str, Any]) -> None:
        t = msg["t"]
        if t not in p.BOAT_MESSAGES:
            self.log.warn(f"unknown message type from the boat: {t[:50]}")
        elif t == p.HELLO:
            self._last_hello = msg
            if self._hello_wait is not None and not self._hello_wait.done():
                self._hello_wait.set_result(msg)
        elif t in p.SENSOR_MESSAGES:
            self._keep_sensor(msg)
        elif t == p.RUNS:
            self._on_runs(msg)
        elif t == p.B_CFG:
            self._boat_cfg = msg
        elif t == p.EVENT and msg.get("what") == p.EV_M_TEST and msg.get("text") in p.MOTORS:
            self._motor_test = msg["text"]
        elif t == p.RUN_END:
            self._on_run_chunk(msg)
        elif t == p.TEL:
            self._last_tel = msg
            self._last_tel_pc_ms = self._pc_ms()
            # A confirmed E-stop is shown until the boat is armed again.
            if msg.get("arm") == p.ARM_ARMED and self._estop["state"] == ESTOP_CONFIRMED:
                self._set_estop(ESTOP_IDLE)
        elif t == p.ACK:
            cmd_id = msg.get("id")
            future = self._ack_waiters.get(cmd_id) if isinstance(cmd_id, int) else None
            if future is not None and not future.done():
                future.set_result(msg)
            if (cmd_id == self._estop["id"] and msg.get("ok") is True
                    and self._estop["state"] in ESTOP_PENDING):
                self.log.info(f"E-STOP confirmed by the boat (id {cmd_id})")
                self._set_estop(ESTOP_CONFIRMED)
                self._estop_wake.set()

    def _on_runs(self, msg: dict[str, Any]) -> None:
        """One part of the boat's run list; the list is complete when every part came."""
        part, parts, runs = msg.get("part"), msg.get("parts"), msg.get("runs")
        if not (isinstance(part, int) and isinstance(parts, int) and 0 <= part < parts and isinstance(runs, list)):
            self.log.warn(f"unusable runs message: {str(msg)[:120]}")
            return
        if part == 0:
            self._runs_parts = {}
        self._runs_parts[part] = [r for r in runs if isinstance(r, dict)]
        if all(i in self._runs_parts for i in range(parts)):
            self._boat_runs = [r for i in range(parts) for r in self._runs_parts[i]]
            self._runs_parts = {}
            self._broadcast({"kind": "boat_runs", "pc_ms": self._pc_ms(), "runs": self._boat_runs})

    def _keep_sensor(self, msg: dict[str, Any]) -> None:
        """Remember what a (re)connecting page needs to show the sensor."""
        t = msg["t"]
        if t == p.CALPT:
            self._calpts[(msg.get("led"), msg.get("gain"), msg.get("pct"))] = msg
        elif t == p.SRUN:
            if msg.get("run") == 1:
                self._sruns = []
            self._sruns = [*self._sruns, msg][-12:]  # a test has at most 9 runs
        elif t == p.SAMPLE:
            self._samples.append(msg)
        else:  # sensor state, cal summary, the latest reading
            self._sensor_last[t] = msg

    def _broadcast(self, envelope: Envelope) -> None:
        for queue in list(self._clients):
            try:
                queue.put_nowait(envelope)
            except asyncio.QueueFull:
                if not self._overflow_warned:
                    self.log.warn("a browser is not keeping up; dropping live data for it")
                    self._overflow_warned = True

    def _pc_ms(self) -> int:
        return int(self._clock() * 1000)
