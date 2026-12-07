"""BleLink: the Bluetooth LE link, against a fake bleak client (never real Bluetooth)."""

import asyncio
from typing import Any

import pytest

import protocol as p
from boat_link import LinkBadLine, LinkConnected, LinkDisconnected, LinkMessage
from boat_link.ble import NUS_RX, NUS_TX, BleLink


class FakeDevice:
    address = "AA:BB:CC:DD:EE:FF"


class FakeClient:
    def __init__(self, on_disconnect: Any, mtu: int = 23) -> None:
        self.on_disconnect = on_disconnect
        self.mtu_size = mtu
        self.notify: Any = None
        self.writes: list[tuple[str, bytes, bool | None]] = []
        self.connected = False
        self.fail_notify = False
        self.fail_write = False
        self.write_delay = 0.0

    async def connect(self) -> None:
        self.connected = True

    async def disconnect(self) -> None:
        self.connected = False

    async def start_notify(self, char: str, callback: Any) -> None:
        if self.fail_notify:
            raise OSError("no NUS service")
        assert char == NUS_TX
        self.notify = callback

    async def write_gatt_char(self, char: str, data: bytes, response: bool | None = None) -> None:
        if self.fail_write:
            raise OSError("write failed")
        if self.write_delay:
            await asyncio.sleep(self.write_delay)
        self.writes.append((char, bytes(data), response))

    # test helpers
    def boat_sends(self, data: bytes) -> None:
        self.notify(None, bytearray(data))

    def drop(self) -> None:
        self.connected = False
        self.on_disconnect(self)


class Setup:
    def __init__(self, found: bool = True, mtu: int = 23) -> None:
        self.found = found
        self.mtu = mtu
        self.clients: list[FakeClient] = []
        self.searches: list[tuple[str, str | None]] = []
        self.link = BleLink(name="Sentinel", finder=self.find, client_factory=self.make)
        self.events: list[Any] = []
        self.link.add_listener(self.events.append)

    async def find(self, name: str, address: str | None, timeout: float) -> Any:
        self.searches.append((name, address))
        return FakeDevice() if self.found else None

    def make(self, device: Any, on_disconnect: Any) -> FakeClient:
        client = FakeClient(on_disconnect, self.mtu)
        self.clients.append(client)
        return client

    @property
    def client(self) -> FakeClient:
        return self.clients[-1]

    def messages(self) -> list[dict[str, Any]]:
        return [e.msg for e in self.events if isinstance(e, LinkMessage)]


async def test_boat_not_found_raises_and_reports_nothing():
    s = Setup(found=False)
    with pytest.raises(ConnectionError, match="not found"):
        await s.link.connect()
    assert not s.link.connected
    assert s.events == []
    assert s.searches == [("Sentinel", None)]


async def test_connect_subscribes_and_reports_the_address():
    s = Setup()
    await s.link.connect()
    assert s.link.connected
    assert isinstance(s.events[0], LinkConnected)
    assert "AA:BB:CC:DD:EE:FF" in s.events[0].description
    assert s.client.notify is not None
    assert s.link.status_extra() == {"ble": {"name": "Sentinel", "address": "AA:BB:CC:DD:EE:FF", "mtu": 23}}


async def test_failed_subscribe_disconnects_and_raises():
    s = Setup()
    real_make = s.make

    def make(device: Any, cb: Any) -> FakeClient:
        c = real_make(device, cb)
        c.fail_notify = True
        return c

    s.link._make_client = make
    with pytest.raises(ConnectionError, match="no NUS service"):
        await s.link.connect()
    assert not s.client.connected
    assert not s.link.connected


async def test_lines_are_collected_across_packets():
    s = Setup()
    await s.link.connect()
    s.client.boat_sends(b'{"t":"ack","id":1,')
    s.client.boat_sends(b'"cmd":"ping","ok":true}\n{"t":"event","ms":5,"what":"note"}\r\n{"t":"te')
    assert s.messages() == [
        {"t": "ack", "id": 1, "cmd": "ping", "ok": True},
        {"t": "event", "ms": 5, "what": "note"},
    ]
    s.client.boat_sends(b'l","ms":7}\n')
    assert s.messages()[-1] == {"t": "tel", "ms": 7}


async def test_a_too_long_line_is_reported_and_the_next_one_is_fine():
    s = Setup()
    await s.link.connect()
    s.client.boat_sends(b'{"t":"x","d":"' + b"a" * 1000)
    s.client.boat_sends(b'aaa"}\n{"t":"ping"}\n')
    bad = [e for e in s.events if isinstance(e, LinkBadLine)]
    assert len(bad) == 1 and bad[0].problem == p.WHY_TOO_LONG
    assert s.messages() == [{"t": "ping"}]


async def test_bad_json_is_reported_never_raised():
    s = Setup()
    await s.link.connect()
    s.client.boat_sends(b"boot: rst:0x1\n\xff\xfe\n")
    bad = [e for e in s.events if isinstance(e, LinkBadLine)]
    assert [b.problem for b in bad] == [p.WHY_BAD_JSON, p.WHY_BAD_JSON]


async def test_writes_are_cut_to_the_mtu_with_response():
    s = Setup(mtu=23)
    await s.link.connect()
    line = await s.link.send({"t": p.ROUTE_END, "id": 123456})
    writes = s.client.writes
    assert all(char == NUS_RX and response is True for char, _, response in writes)
    assert all(len(data) <= 20 for _, data, _ in writes)
    assert b"".join(data for _, data, _ in writes) == (line + "\n").encode()


async def test_lines_sent_together_never_interleave():
    s = Setup(mtu=23)
    await s.link.connect()
    s.client.write_delay = 0.001
    a = {"t": p.PING, "id": 1, "pad": "a" * 40}
    b = {"t": p.PING, "id": 2, "pad": "b" * 40}
    await asyncio.gather(s.link.send(a), s.link.send(b))
    sent = b"".join(data for _, data, _ in s.client.writes).decode()
    assert sent in (p.encode(a) + "\n" + p.encode(b) + "\n", p.encode(b) + "\n" + p.encode(a) + "\n")


async def test_write_failure_raises_connection_error():
    s = Setup()
    await s.link.connect()
    s.client.fail_write = True
    with pytest.raises(ConnectionError):
        await s.link.send({"t": p.PING, "id": 1})


async def test_link_lost_is_reported_once_and_reconnect_works():
    s = Setup()
    await s.link.connect()
    old = s.client
    old.drop()
    assert not s.link.connected
    assert isinstance(s.events[-1], LinkDisconnected)
    with pytest.raises(ConnectionError):
        await s.link.send({"t": p.PING, "id": 1})
    await s.link.connect()
    assert s.link.connected and s.client is not old
    old.drop()  # a late callback from the old connection changes nothing
    assert s.link.connected
    assert sum(isinstance(e, LinkDisconnected) for e in s.events) == 1


async def test_disconnect_by_the_app():
    s = Setup()
    await s.link.connect()
    await s.link.disconnect()
    assert not s.client.connected
    assert isinstance(s.events[-1], LinkDisconnected)
    assert s.events[-1].reason == "closed by the app"
    s.client.drop()  # bleak's callback afterwards: no second event
    assert sum(isinstance(e, LinkDisconnected) for e in s.events) == 1


async def test_callbacks_from_another_thread_reach_the_loop():
    s = Setup()
    await s.link.connect()
    await asyncio.to_thread(s.client.boat_sends, b'{"t":"ping"}\n')
    await asyncio.sleep(0.01)
    assert s.messages() == [{"t": "ping"}]
