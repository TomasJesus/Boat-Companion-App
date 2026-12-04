"""SimLink: a BoatLink to the simulated boat (sim.SimBoat), in the same process.

Messages still travel as encoded text lines, so the simulator exercises the same encode /
decode path as a real link. Lines from the boat are delivered on the next turn of the event
loop (never inside send()), like data arriving over a wire.

The simulated boat runs from backend start to stop, whether or not the link is connected:
a real boat keeps going when the link drops.

Range: `set_in_range(False)` takes the link down as if the boat sailed out of Bluetooth range
(connect then fails until it is back in range). With `dropouts=True` that happens by itself
now and then, like at the lake.
"""

import asyncio
import random
from typing import Any

from sim.boat import SimBoat

from .base import BoatLink

# Random dropouts: in range for 45-120 s, then out of range for 5-15 s.
IN_RANGE_SECONDS = (45.0, 120.0)
OUT_OF_RANGE_SECONDS = (5.0, 15.0)


class SimLink(BoatLink):
    kind = "sim"

    def __init__(
        self,
        boat: SimBoat,
        *,
        period: float = 1.0,
        dropouts: bool = False,
        rng: random.Random | None = None,
    ) -> None:
        super().__init__()
        self.boat = boat
        self.dropouts = dropouts
        self._period = period
        self._rng = rng or random.Random()
        self._in_range = True
        self._tasks: list[asyncio.Task[None]] = []
        boat.on_line = self._from_boat

    @property
    def description(self) -> str:
        return f"simulated boat '{self.boat.name}'"

    @property
    def in_range(self) -> bool:
        return self._in_range

    def status_extra(self) -> dict[str, Any]:
        return {
            "sim": {
                "in_range": self._in_range,
                "dropouts": self.dropouts,
                "time_factor": self.boat.time_factor,
            }
        }

    def set_in_range(self, in_range: bool) -> None:
        """Move the simulated boat into or out of Bluetooth range."""
        self._in_range = in_range
        if not in_range and self._connected:
            self._set_disconnected("out of range (simulated)")
            self.boat.link_down()

    async def startup(self) -> None:
        self._tasks.append(asyncio.create_task(self.boat.run(self._period), name="sim-boat"))
        if self.dropouts:
            self._tasks.append(asyncio.create_task(self._random_dropouts(), name="sim-dropouts"))

    async def shutdown(self) -> None:
        await super().shutdown()
        for task in self._tasks:
            task.cancel()
        for task in self._tasks:
            try:
                await task
            except asyncio.CancelledError:
                pass
        self._tasks.clear()

    async def connect(self) -> None:
        if self._connected:
            return
        if not self._in_range:
            raise ConnectionError("out of range (simulated)")
        self._set_connected(self.description)
        self.boat.link_up()

    async def disconnect(self) -> None:
        if not self._connected:
            return
        self._set_disconnected("closed by the app")
        self.boat.link_down()

    async def _write_line(self, line: str) -> None:
        self.boat.receive_line(line)

    def _from_boat(self, line: str) -> None:
        # While disconnected the boat's lines go nowhere, as with a real radio link.
        if not self._connected:
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:  # no event loop (plain synchronous use): deliver now
            self._received_line(line)
            return
        loop.call_soon(self._deliver, line)

    def _deliver(self, line: str) -> None:
        if self._connected:  # the link may have dropped in the meantime
            self._received_line(line)

    async def _random_dropouts(self) -> None:
        while True:
            await asyncio.sleep(self._rng.uniform(*IN_RANGE_SECONDS))
            self.set_in_range(False)
            await asyncio.sleep(self._rng.uniform(*OUT_OF_RANGE_SECONDS))
            self.set_in_range(True)
