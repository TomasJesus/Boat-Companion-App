"""BleLink: a BoatLink over Bluetooth LE to the real boat (BoatLink firmware), with bleak.

Nordic UART Service (docs/PROTOCOL.md section 2): the boat sends lines as notifications on TX,
we write lines to RX. Both directions are a byte stream: a line may come in several packets,
and one packet may end one line and start the next.

Connecting = find the boat by its Bluetooth name (or address), connect, subscribe to TX. The
hub calls connect() again every few seconds while the link is down, so going out of range and
coming back needs nothing special here. No pairing: the protocol's shared key does that job.
"""

import asyncio
import logging
from collections.abc import Awaitable, Callable
from typing import Any, Protocol

import protocol

from .base import BoatLink, LinkBadLine

log = logging.getLogger(__name__)

NUS_SERVICE = "6e400001-b5a3-f393-e0a9-e50e24dcca9e"
NUS_RX = "6e400002-b5a3-f393-e0a9-e50e24dcca9e"  # app -> boat (write)
NUS_TX = "6e400003-b5a3-f393-e0a9-e50e24dcca9e"  # boat -> app (notify)

DEFAULT_NAME = "Sentinel"  # BOATLINK_NAME in the firmware
SCAN_SECONDS = 5.0
CONNECT_SECONDS = 15.0
MIN_PACKET = 20  # BLE's smallest payload (MTU 23 - 3)


class Client(Protocol):
    """The part of bleak.BleakClient we use (tests pass a fake)."""

    @property
    def mtu_size(self) -> int: ...
    async def connect(self) -> Any: ...
    async def disconnect(self) -> Any: ...
    async def start_notify(self, char: str, callback: Callable[[Any, bytearray], None]) -> None: ...
    async def write_gatt_char(self, char: str, data: bytes, response: bool | None = None) -> None: ...


# find(name, address, timeout) -> a device (or None); make_client(device, on_disconnect) -> Client
Finder = Callable[[str, str | None, float], Awaitable[Any]]
ClientFactory = Callable[[Any, Callable[[Any], None]], Client]


async def find_boat(name: str, address: str | None, timeout: float) -> Any:
    """Scan for the boat: by address when given, else by its advertised name."""
    from bleak import BleakScanner  # imported here so the simulator never needs Bluetooth

    if address:
        return await BleakScanner.find_device_by_address(address, timeout=timeout)
    return await BleakScanner.find_device_by_filter(
        lambda device, adv: (adv.local_name or device.name) == name, timeout=timeout)


def make_bleak_client(device: Any, on_disconnect: Callable[[Any], None]) -> Client:
    from bleak import BleakClient

    # No cached GATT table: after re-flashing the boat, Windows would otherwise use a stale one.
    return BleakClient(device, disconnected_callback=on_disconnect, timeout=CONNECT_SECONDS,
                       winrt={"use_cached_services": False})


class BleLink(BoatLink):
    kind = "ble"

    def __init__(
        self,
        *,
        name: str = DEFAULT_NAME,
        address: str | None = None,
        scan_seconds: float = SCAN_SECONDS,
        finder: Finder = find_boat,
        client_factory: ClientFactory = make_bleak_client,
    ) -> None:
        super().__init__()
        self.name = name
        self.address = address
        self.scan_seconds = scan_seconds
        self._find = finder
        self._make_client = client_factory
        self._client: Client | None = None
        self._found_address: str | None = None
        self._buffer = bytearray()
        self._skipping = False  # inside a line that is too long: drop until its end
        self._write_lock = asyncio.Lock()  # one line at a time, so lines never interleave
        self._loop: asyncio.AbstractEventLoop | None = None

    @property
    def description(self) -> str:
        where = self.address or self._found_address
        return f"Bluetooth boat '{self.name}'" + (f" ({where})" if where else "")

    def status_extra(self) -> dict[str, Any]:
        mtu = self._client.mtu_size if self._client is not None else None
        return {"ble": {"name": self.name, "address": self.address or self._found_address, "mtu": mtu}}

    # ---- connecting ----

    async def connect(self) -> None:
        if self._connected:
            return
        self._loop = asyncio.get_running_loop()
        device = await self._find(self.name, self.address, self.scan_seconds)
        if device is None:
            who = self.address or f"'{self.name}'"
            raise ConnectionError(f"boat {who} not found (switched on? in range?)")
        client = self._make_client(device, self._on_disconnect)
        try:
            await client.connect()
            self._buffer.clear()
            self._skipping = False
            await client.start_notify(NUS_TX, self._on_notify)
        except Exception as e:
            try:
                await client.disconnect()
            except Exception:  # already gone: nothing to clean up
                pass
            raise ConnectionError(f"cannot connect to the boat: {e}") from e
        self._client = client
        self._found_address = getattr(device, "address", None)
        self._set_connected(self.description)

    async def disconnect(self) -> None:
        client, self._client = self._client, None
        if client is not None:
            try:
                await client.disconnect()
            except Exception as e:  # the link may already be gone
                log.info("Bluetooth disconnect: %s", e)
        if self._connected:
            self._set_disconnected("closed by the app")

    def _on_disconnect(self, client: Any) -> None:
        # bleak may call this from its own thread: hand it to the event loop.
        self._call_in_loop(self._lost, client)

    def _lost(self, client: Any) -> None:
        if client is not self._client:
            return  # an old connection, or our own disconnect()
        self._client = None
        if self._connected:
            self._set_disconnected("Bluetooth link lost (out of range or boat off)")

    # ---- receiving ----

    def _on_notify(self, _char: Any, data: bytearray) -> None:
        self._call_in_loop(self._received_bytes, bytes(data))

    def _received_bytes(self, data: bytes) -> None:
        """Collect bytes into lines (PROTOCOL.md 3). Too-long lines are reported, not kept."""
        if not self._connected:
            return
        start = 0
        while True:
            end = data.find(b"\n", start)
            chunk = data[start:] if end < 0 else data[start:end]
            if not self._skipping:
                self._buffer += chunk
                if len(self._buffer) + 1 > protocol.MAX_BOAT_LINE:
                    self._emit(LinkBadLine(self._text(self._buffer[:80]) + "...", protocol.WHY_TOO_LONG))
                    self._buffer.clear()
                    self._skipping = True
            if end < 0:
                return
            if not self._skipping:
                line = self._text(self._buffer)
                self._buffer.clear()
                self._received_line(line)
            self._skipping = False
            start = end + 1

    @staticmethod
    def _text(raw: bytes | bytearray) -> str:
        # The protocol is ASCII; anything else is shown as "?" and fails to decode as a message.
        return raw.decode("ascii", errors="replace")

    # ---- sending ----

    async def _write_line(self, line: str) -> None:
        client = self._client
        if client is None:
            raise ConnectionError("link is not connected")
        data = (line + "\n").encode("ascii")  # protocol.encode() only makes ASCII
        size = max(MIN_PACKET, (client.mtu_size or 23) - 3)
        async with self._write_lock:
            try:
                for i in range(0, len(data), size):
                    # With response: packets arrive in order and none is lost (PROTOCOL.md 2).
                    await client.write_gatt_char(NUS_RX, data[i : i + size], response=True)
            except Exception as e:
                raise ConnectionError(f"Bluetooth write failed: {e}") from e

    # ---- helpers ----

    def _call_in_loop(self, fn: Callable[..., None], *args: Any) -> None:
        loop = self._loop
        if loop is None or loop.is_closed():
            return
        try:
            running = asyncio.get_running_loop()
        except RuntimeError:
            running = None
        if running is loop:
            fn(*args)
        else:
            loop.call_soon_threadsafe(fn, *args)
