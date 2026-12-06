"""The simulated bacteria sensor on the boat (protocol v1, PROTOCOL.md section 9).

Messages in the shapes of the BacteriaSensor library's structs (`sensor`, `reading`, `srun`,
`sample`, `cal`, `calpt`) with canned data. It imitates behaviour and timing (busy, refusals,
the confirmation runs, the calibration grid); it does NOT reimplement the detection: every
sample gets a hidden canned "bloom" level and the answer is read from that.

Long work (a test, a calibration) runs as a job: a generator that yields how many simulated
seconds to wait before its next step, so it follows the simulator's time factor.
"""

import math
import random
from collections.abc import Callable, Generator, Iterator
from dataclasses import dataclass
from typing import Any

import protocol as p

FS = 18000  # full scale (counts)
SAT_LEVEL = 0.75 * FS  # readings from here up count as saturated
DEFAULT_GAIN = 7  # 64x
GAIN_FACTOR = [0.5 * 2**i / 64 for i in range(len(p.GAINS))]  # relative to 64x

TEST_PHASE_S = 0.5  # simulated seconds per phase (a run = 4 phases = 2 s)
CAL_PHASE_S = 0.1  # calibration: 0.4 s per grid step, ~45 s for the grid at x1
SWEEP_POWERS = (30, 50, 70, 100, 100, 70, 50, 30)  # confirmation runs: 2 passes
CYANO_MIN, ALGAE_MIN = 100, 40  # thresholds in percent
READING_GAP_S = 0.25  # at most 4 readings per (boat) second go out (PROTOCOL.md section 9)

# Canned channel counts at 64x and 100 % LED power in clean water (F1 … F8, Clear, NIR).
BLUE_LIGHT = (2000, 9000, 14000, 4000, 1500, 800, 600, 500, 16000, 900)
AMBER_LIGHT = (200, 300, 500, 1500, 6000, 14000, 5000, 1500, 15000, 800)
DARK = (150, 160, 170, 180, 200, 210, 220, 230, 400, 300)
F3, F6, F7, F8 = 2, 5, 6, 7

TEXTS = {
    "cyano": "Cyanobacteria likely",
    "algae": "No cyanobacteria (other algae)",
    "clear": "No cyanobacteria",
    "uncertain": "Uncertain",
}
STATUS_NAMES = {"o": "ok", "s": "saturated", "w": "weak", "a": "ambient_light", "u": "unstable", "-": "none"}

Job = Iterator[float]
Where = tuple[float, float, bool]  # lat, lon, fix


@dataclass(frozen=True)
class Water:
    """The hidden truth of one sample (0 … 1). Only the simulator knows it."""

    bloom: float  # cyanobacteria
    algae: float  # other algae


CLEAN = Water(0.0, 0.0)
BENCH_SAMPLES = (Water(0.05, 0.05), Water(0.08, 0.6), Water(0.6, 0.3), Water(0.26, 0.2))


def water_at(lat: float, lon: float) -> Water:
    """Canned patches of bloom (~100 m across) so samples on a route differ from place to place."""
    v = math.sin(lat * 2 * math.pi / 0.002) * math.cos(lon * 2 * math.pi / 0.0035)
    return Water(max(0.0, v) * 0.7, 0.3 + 0.3 * math.cos(lat * 2 * math.pi / 0.003))


def point_status(led: str, gain: int, pct: int) -> str:
    """Calibration grid letter of one setting in clean water: o ok, s saturated, w weak."""
    light = BLUE_LIGHT if led == "blue" else AMBER_LIGHT
    g = GAIN_FACTOR[gain]
    if max((d + c * pct / 100) * g for d, c in zip(DARK, light)) >= SAT_LEVEL:
        return "s"
    ref = F3 if led == "blue" else F6
    return "w" if light[ref] * pct / 100 * g < 200 else "o"


def full_grid() -> dict[str, list[str]]:
    """The grid a calibration measures: one string per gain, one letter per power step."""
    return {led: ["".join(point_status(led, g, q) for q in p.POWERS) for g in range(len(p.GAINS))] for led in ("blue", "amber")}


class SimSensor:
    def __init__(self, send: Callable[[dict[str, Any]], None], where: Callable[[], Where],
                 clock_ms: Callable[[], int], rng: random.Random | None = None) -> None:
        self._send = send
        self._where = where
        self._ms = clock_ms
        self._rng = rng or random.Random()

        self.found = True
        self.led = "off"
        self.led_pct = 0
        self.gain = DEFAULT_GAIN
        self.pct = 50  # LED power of a test's first run
        self.grid: dict[str, list[str]] | None = full_grid()  # a calibration is stored at boot
        self.calibrating = False
        self.cal_pct = 0
        self.samples = 0  # sample number since start-up

        self._job: Job | None = None
        self._wait = 0.0
        self._now = 0.0  # simulated seconds since start-up (the boat's own time)
        self._last_reading: float | None = None
        self.result: dict[str, Any] | None = None  # the last test's sample, for the boat

    # ---- state ----

    @property
    def busy(self) -> bool:
        return self._job is not None

    def has_point(self, led: str, gain: int, pct: int) -> bool:
        """A usable calibration point for this setting (between two steps: both neighbours)."""
        if self.grid is None or pct < 10:
            return False
        row = self.grid[led][gain]
        lo, hi = math.floor(pct / 10) - 1, math.ceil(pct / 10) - 1
        return row[lo] == "o" and row[hi] == "o"

    def cal_ok(self) -> bool:
        return self.has_point("blue", self.gain, self.pct) and self.has_point("amber", self.gain, self.pct)

    def state_msg(self) -> dict[str, Any]:
        return {
            "t": p.SENSOR, "found": self.found, "busy": self.busy, "testing": self.busy and not self.calibrating,
            "calibrating": self.calibrating, "cal_pct": self.cal_pct, "cal_stored": self.grid is not None,
            "cal_ok": self.cal_ok(), "led": self.led, "led_pct": self.led_pct if self.led != "off" else 0,
            "gain": self.gain, "pct": self.pct, "fs": FS,
        }

    def hello(self) -> None:
        """After the boat's hello: the state and the calibration summary."""
        self._send(self.state_msg())
        self._send(self._cal_summary())

    # ---- commands ----

    def command(self, cmd: str, msg: dict[str, Any]) -> str | None:
        """One sensor command (the boat already refused it while armed). None or the refusal."""
        if cmd == p.S_GET:
            self._send(self.state_msg())
            if self.grid is not None:
                for led in ("blue", "amber"):
                    for gi in range(len(p.GAINS)):
                        for q in p.POWERS:
                            self._send(self._calpt(led, gi, q, self.grid[led][gi][q // 10 - 1]))
            self._send(self._cal_summary())
            return None
        if cmd == p.S_STOP:
            self.stop()
            return None
        if self.busy:
            return p.WHY_BUSY
        if cmd == p.S_SET:
            why = self._set(msg)
            if why:
                return why
        elif not self.found:
            return p.WHY_NO_SENSOR
        elif cmd == p.S_LED:
            led, pct = msg.get("led"), msg.get("pct", 100)
            if led not in p.LEDS or not _int_in(pct, 0, 100):
                return p.WHY_BAD
            self.led, self.led_pct = led, pct if led != "off" else 0
        elif cmd == p.S_READ:
            self._send_reading("single", "", self.led, self.led_pct, self._counts(self.led, self.led_pct, CLEAN), force=True)
            return None
        elif cmd == p.S_TEST:
            self._start(self._test_job(self._rng.choice(BENCH_SAMPLES)))
            return None
        elif cmd == p.S_CAL:
            self.calibrating, self.cal_pct = True, 0
            self._start(self._cal_job())
            return None
        else:
            return p.WHY_UNKNOWN
        self._send(self.state_msg())
        return None

    def _set(self, msg: dict[str, Any]) -> str | None:
        gain, pct = msg.get("gain"), msg.get("pct")
        if gain is None and pct is None:
            return p.WHY_BAD
        if gain is not None and not _int_in(gain, 0, len(p.GAINS) - 1):
            return p.WHY_BAD
        if pct is not None and not _int_in(pct, 10, 100):
            return p.WHY_BAD
        if gain is not None:
            self.gain = gain
        if pct is not None:
            self.pct = pct
        return None

    def sample(self) -> bool:
        """The boat takes a sample on its own (on a mission). False when busy or missing."""
        if self.busy or not self.found:
            return False
        lat, lon, _ = self._where()
        self._start(self._test_job(water_at(lat, lon)))
        return True

    def stop(self) -> None:
        """Stop a running test / calibration at once: no result, LEDs off."""
        if self._job is None:
            return
        self._job = None
        self.calibrating = False
        self.led, self.led_pct = "off", 0
        self._send(self.state_msg())

    # ---- time ----

    def advance(self, seconds: float) -> None:
        """`seconds` of simulated time have passed: run the job's due steps."""
        end = self._now + seconds
        while self._job is not None:
            if self._wait > seconds:
                self._wait -= seconds
                break
            seconds -= self._wait
            self._now = end - seconds
            try:
                self._wait = next(self._job)
            except StopIteration:
                self._job = None
                self.calibrating = False
                self.led, self.led_pct = "off", 0
                self._send(self.state_msg())
        self._now = end

    def _start(self, job: Job) -> None:
        self._job, self._wait = job, 0.0
        self.led, self.led_pct = "off", 0
        self.result = None
        self._send(self.state_msg())

    # ---- jobs ----

    def _phases(self, pb: int, pa: int, water: Water, phase_s: float, src: str) -> Generator[float, None, dict[str, list[int]]]:
        """dark, blue, dark, amber: one reading per phase."""
        phases: dict[str, list[int]] = {}
        for phase, led, pct in (("dark1", "off", 0), ("blue", "blue", pb), ("dark2", "off", 0), ("amber", "amber", pa)):
            self.led, self.led_pct = led, pct
            yield phase_s
            phases[phase] = self._counts(led, pct, water)
            self._send_reading(src, phase, led, pct, phases[phase])
        self.led, self.led_pct = "off", 0
        return phases

    def _test_job(self, water: Water) -> Job:
        started = self._ms()
        powers = [self.pct]
        cyano_votes, clear_votes, answered, runs = 0, 0, 0, 1
        first: dict[str, Any] | None = None
        run = 0
        while run < len(powers):
            pw = powers[run]
            run += 1
            phases = yield from self._phases(pw, pw, water, TEST_PHASE_S, "test")
            srun = self._srun(water, phases, run, runs, 0 if run == 1 else (1 if run <= 5 else 2), pw)
            self._send(srun)
            first = first or srun
            if srun["says"] != "uncertain" or srun["reason"] == "near_threshold":
                answered += 1  # near the threshold is an answer, just not a clear one
            if srun["says"] == "cyano":
                cyano_votes += 1
            if srun["says"] == "clear":
                clear_votes += 1
            if run == 1 and (srun["says"] == "cyano" or srun["reason"] == "near_threshold"):
                powers += SWEEP_POWERS  # the library checks again at other LED powers
                runs = len(powers)
        says, reason = self._final(first or {}, runs, answered, cyano_votes, clear_votes, water)
        lat, lon, fix = self._where()
        self.samples += 1
        self.result = {
            "t": p.SAMPLE, "ms": self._ms(), "n": self.samples, "lat": round(lat, 6), "lon": round(lon, 6),
            "fix": fix, "says": says, "text": TEXTS[says] + (f": {reason.replace('_', ' ')}" if reason else ""),
            "reason": reason, "cyano": (first or {}).get("cyano", 0), "cyano_min": CYANO_MIN,
            "algae": (first or {}).get("algae", 0), "back": (first or {}).get("back_a", 0),
            "runs": runs, "runs_cyano": cyano_votes, "dur": self._ms() - started,
        }
        self._send(self.result)

    def _final(self, first: dict[str, Any], runs: int, answered: int, cyano_votes: int, clear_votes: int,
               water: Water) -> tuple[str, str]:
        """The test's answer (canned rule, not the library's detection)."""
        if runs == 1:
            if first.get("says") == "clear":
                return ("algae" if first.get("algae", 0) > ALGAE_MIN else "clear"), ""
            return first.get("says", "uncertain"), first.get("reason", "")
        if answered < runs / 2:
            return "uncertain", "few_valid"
        decisive = cyano_votes + clear_votes  # runs near the threshold decide nothing
        if decisive < answered / 2:
            return "uncertain", "near_threshold"
        share = cyano_votes / decisive
        if share >= 0.67:
            return "cyano", ""
        if share <= 0.33:
            return ("algae" if water.algae * 150 > ALGAE_MIN else "clear"), ""
        return "uncertain", "inconsistent"

    def _cal_job(self) -> Job:
        saved_gain = self.gain
        steps = len(p.GAINS) * len(p.POWERS)
        grid = {led: [["-"] * len(p.POWERS) for _ in p.GAINS] for led in ("blue", "amber")}
        try:
            for gi in range(len(p.GAINS)):
                both_saturated = False
                for qi, q in enumerate(p.POWERS):
                    if not both_saturated:  # once both saturate, higher powers are known
                        self.gain = gi
                        yield from self._phases(q, q, CLEAN, CAL_PHASE_S, "calibration")
                    for led in ("blue", "amber"):
                        grid[led][gi][qi] = "s" if both_saturated else point_status(led, gi, q)
                    both_saturated = grid["blue"][gi][qi] == grid["amber"][gi][qi] == "s"
                    pct = round(100 * (gi * len(p.POWERS) + qi + 1) / steps)
                    if pct != self.cal_pct:
                        self.cal_pct = pct
                        self._send(self.state_msg())
        finally:
            self.gain = saved_gain
        self.grid = {led: ["".join(row) for row in rows] for led, rows in grid.items()}
        self.calibrating = False
        self._send(self._cal_summary(ok=True))

    # ---- canned data ----

    def _counts(self, led: str, pct: int, water: Water) -> list[int]:
        g = GAIN_FACTOR[self.gain]
        light = BLUE_LIGHT if led == "blue" else AMBER_LIGHT if led == "amber" else (0,) * 10
        ch = [(d + c * pct / 100) * g for d, c in zip(DARK, light)]
        k = pct / 100 * g
        if led == "blue":
            ch[F8] += 3000 * water.algae * k + 800 * water.bloom * k
        elif led == "amber":
            ch[F8] += 4000 * water.bloom * k
            ch[F7] += 1500 * water.bloom * k
        return [max(0, min(FS, round(c * self._rng.uniform(0.98, 1.02)))) for c in ch]

    def _srun(self, water: Water, phases: dict[str, list[int]], run: int, runs: int, pass_: int, pw: int) -> dict[str, Any]:
        """One run's message, with a canned answer for that run alone."""
        sat = any(c >= SAT_LEVEL for ch in phases.values() for c in ch)
        j = self._rng.uniform(0.9, 1.1)
        cal = self.grid is not None
        sig = {"cyano": round(water.bloom * 400 * j), "algae": round(water.algae * 150 * j), "pc": round(water.bloom * 120 * j)}
        if not cal:
            says, reason = "uncertain", "not_calibrated"
        elif not (self.has_point("blue", self.gain, pw) and self.has_point("amber", self.gain, pw)):
            says, reason = "uncertain", "no_cal_point"
        elif sat:
            says, reason = "uncertain", "saturated"
        elif abs(sig["cyano"] - CYANO_MIN) <= CYANO_MIN * 0.1:
            says, reason = "uncertain", "near_threshold"
        else:
            says, reason = ("cyano" if sig["cyano"] > CYANO_MIN else "clear"), ""
        if not cal:
            sig = {"cyano": 0, "algae": 0, "pc": 0}
        return {
            "t": p.SRUN, "ms": self._ms(), "run": run, "runs": runs, "pass": pass_, "gain": self.gain,
            "pb": pw, "pa": pw, "sat": sat, "says": says, "reason": reason, "cal": cal,
            "cyano": sig["cyano"], "cyano_min": CYANO_MIN, "algae": sig["algae"], "algae_min": ALGAE_MIN, "pc": sig["pc"],
            "back_b": self._rng.randint(85, 100), "back_a": self._rng.randint(85, 100),
            "move_b": self._rng.randint(0, 4), "move_a": self._rng.randint(0, 4),
            **phases,
        }

    # ---- messages ----

    def _send_reading(self, src: str, phase: str, led: str, pct: int, ch: list[int], force: bool = False) -> None:
        if not force and self._last_reading is not None and self._now - self._last_reading < READING_GAP_S - 1e-9:
            return  # thinned, like the library: at most 4 per second
        self._last_reading = self._now
        self._send({"t": p.READING, "ms": self._ms(), "src": src, "phase": phase, "led": led,
                    "led_pct": pct if led != "off" else 0, "gain": self.gain, "fs": FS,
                    "sat": [int(c >= SAT_LEVEL) for c in ch], "ch": ch})

    def _calpt(self, led: str, gain: int, pct: int, status: str) -> dict[str, Any]:
        light = BLUE_LIGHT if led == "blue" else AMBER_LIGHT
        g = GAIN_FACTOR[gain]
        return {"t": p.CALPT, "led": led, "gain": gain, "pct": pct, "status": STATUS_NAMES[status],
                "min": (ALGAE_MIN if led == "blue" else CYANO_MIN) if status == "o" else 0,
                "blank": [min(FS, round((d + c * pct / 100) * g)) for d, c in zip(DARK, light)],
                "noise": [max(1, round(c * pct / 100 * g * 0.01)) for c in light]}

    def _cal_summary(self, ok: bool = False) -> dict[str, Any]:
        """`ok` only right after a calibration (passed and saved), as the library reports it."""
        grid = self.grid
        msg: dict[str, Any] = {"t": p.CAL, "stored": grid is not None}
        if ok:
            msg["ok"] = grid is not None
        empty = ["-" * len(p.POWERS)] * len(p.GAINS)
        msg |= {"usable_b": sum(r.count("o") for r in grid["blue"]) if grid else 0,
                "usable_a": sum(r.count("o") for r in grid["amber"]) if grid else 0,
                "blue": grid["blue"] if grid else empty, "amber": grid["amber"] if grid else empty}
        return msg


def _int_in(v: Any, lo: int, hi: int) -> bool:
    return isinstance(v, int) and not isinstance(v, bool) and lo <= v <= hi
