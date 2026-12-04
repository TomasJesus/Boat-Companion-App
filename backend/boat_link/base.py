"""The interface every boat link implements (sim, later serial and ble).

The rest of the backend only ever talks to a BoatLink, so it never knows which one it has.
A link reports what happens as events, delivered to listeners in the order they happen:

    LinkConnected     the link is up
    LinkDisconnected  the link is down (closed, out of range, cable pulled ...)
    LinkMessage       a line from the boat that decoded to a message
    LinkBadLine       a line from the boat that could not be used (bad JSON, too long ...)
    LinkError         a problem in the link itself (e.g. a failed connect)

Listeners are plain functions and must not block: they run on the event loop.
"""

import logging
from abc import ABC, abstractmethod
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

import protocol

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class LinkConnected:
    description: str


@dataclass(frozen=True)
class LinkDisconnected:
    reason: str


@dataclass(frozen=True)
class LinkMessage:
    line: str  # the line exactly as received, without the newline
    msg: dict[str, Any]


@dataclass(frozen=True)
class LinkBadLine:
    line: str
    problem: str  # protocol.WHY_BAD_JSON / WHY_NO_TYPE / WHY_TOO_LONG


@dataclass(frozen=True)
class LinkError:
    text: str


LinkEvent = LinkConnected | LinkDisconnected | LinkMessage | LinkBadLine | LinkError
Listener = Callable[[LinkEvent], None]


class BoatLink(ABC):
    """Base class. Subclasses implement connect / disconnect / _write_line and call
    _received_line() for every line from the boat."""

    kind: str = "?"  # "sim", "serial" or "ble": written in the session log header

    def __init__(self) -> None:
        self._listeners: list[Listener] = []
        self._connected = False

    # ---- used by the rest of the backend ----

    def add_listener(self, listener: Listener) -> None:
        self._listeners.append(listener)

    @property
    def connected(self) -> bool:
        return self._connected

    @property
    @abstractmethod
    def description(self) -> str:
        """Human-readable name of what we are (or would be) connected to."""

    def status_extra(self) -> dict[str, Any]:
        """Extra link-specific fields for the status (e.g. the simulator's settings)."""
        return {}

    async def startup(self) -> None:
        """Called once when the backend starts. Default: nothing."""

    async def shutdown(self) -> None:
        """Called once when the backend stops. Default: disconnect."""
        if self._connected:
            await self.disconnect()

    @abstractmethod
    async def connect(self) -> None:
        """Connect. Emits LinkConnected on success; raises ConnectionError on failure."""

    @abstractmethod
    async def disconnect(self) -> None:
        """Disconnect. Emits LinkDisconnected."""

    async def send(self, msg: dict[str, Any]) -> str:
        """Encode and send one message. Returns the line sent (without the newline).

        Raises protocol.ProtocolError for a message that cannot be encoded and
        ConnectionError when the link is down.
        """
        line = protocol.encode(msg)
        await self.send_line(line)
        return line

    async def send_line(self, line: str) -> None:
        """Send one already-encoded line (without the newline)."""
        if not self._connected:
            raise ConnectionError("link is not connected")
        await self._write_line(line)

    # ---- for subclasses ----

    @abstractmethod
    async def _write_line(self, line: str) -> None:
        """Put one line (newline added by the subclass if its transport needs one) on the wire."""

    def _set_connected(self, description: str) -> None:
        self._connected = True
        self._emit(LinkConnected(description))

    def _set_disconnected(self, reason: str) -> None:
        self._connected = False
        self._emit(LinkDisconnected(reason))

    def _received_line(self, line: str) -> None:
        """Decode one received line and report it. Bad lines are reported, never raised."""
        line = line.rstrip("\r\n")
        if not line:
            return
        decoded = protocol.decode(line)
        if decoded.msg is not None:
            self._emit(LinkMessage(line, decoded.msg))
        else:
            self._emit(LinkBadLine(line, decoded.problem or "?"))

    def _emit(self, event: LinkEvent) -> None:
        for listener in list(self._listeners):
            try:
                listener(event)
            except Exception:  # a bug in one listener must not stop the link
                log.exception("link listener failed on %r", event)
