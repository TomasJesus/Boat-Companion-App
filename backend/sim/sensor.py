"""The simulated bacteria sensor on the boat (sensor part of the TEMPORARY protocol "temp-1").

Messages in the sensor bench protocol's shapes (`sensor`, `reading`, `test`, `detect`,
`calpt`, `cal`) with canned data. It imitates behaviour and timing (busy, refusals, the
confirmation sweep, the calibration grid); it does NOT reimplement the detection: every sample
gets a hidden canned "bloom" level and the answer is read from that.

Long work (a test, a calibration) runs as a job: a generator that yields how many simulated
seconds to wait before its next step, so it follows the simulator's time factor.
"""

import math
import random
from collections import Counter
from collections.abc import Callable, Generator, Iterator
from dataclasses import dataclass
from typing import Any

import protocol as p

FS = 18000  # full scale at atime 29 / astep 599: min((29+1)*(599+1), 65535)
ATIME, ASTEP = 29, 599
SAT_LEVEL = 0.75 * FS  # the firmware counts readings from 75 % of fs as saturated
GAIN_FACTOR = {g: float(g[:-1]) / 64 for g in p.GAINS}  # relative to 64x

TEST_PHASE_S = 0.5  # simulated seconds per test phase (a test = 4 phases = 2 s)
CAL_PHASE_S = 0.25  # calibration: 1 s per grid step, ~2 min for the grid at x1
SWEEP_DUTIES = (30, 50, 70, 100, 100, 70, 50, 30)  # confirmation sweep: 2 passes
CHL_AMBER_MIN, CHL_BLUE_MIN = 100, 40  # thresholds in percent (bench defaults)

# Canned channel counts at 64x and 100 % duty in clean water (F1 … F8, CLEAR, NIR).
BLUE_LIGHT = (2000, 9000, 14000, 4000, 1500, 800, 600, 500, 16000, 900)
AMBER_LIGHT = (200, 300, 500, 1500, 6000, 14000, 5000, 1500, 15000, 800)
DARK = (150, 160, 170, 180, 200, 210, 220, 230, 400, 300)
F3, F6, F7, F8 = 2, 5, 6, 7

LABELS = {
    "cyano": "Cyanobacteria likely",
    "algae": "Other algae, no cyanobacteria",
    "clear": "No cyanobacteria",
}

Job = Iterator[float]
Point = tuple[float, float]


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


def point_status(led: str, gain: str, duty: int) -> str:
    """Calibration grid letter of one setting in clean water: o ok, s saturated, w weak."""
    light = BLUE_LIGHT if led == "blue" else AMBER_LIGHT
    g = GAIN_FACTOR[gain]
    if max((d + c * duty / 100) * g for d, c in zip(DARK, light)) >= SAT_LEVEL:
        return "s"
    ref = F3 if led == "blue" else F6
    return "w" if light[ref] * duty / 100 * g < 200 else "o"


def full_grid() -> dict[str, list[str]]:
    """The grid a calibration measures: one string per gain, one letter per duty step.
    Once both LEDs saturate at a gain, higher duties are skipped (still "s")."""
    return {led: ["".join(point_status(led, g, d) for d in p.CAL_DUTIES) for g in p.GAINS] for led in ("blue", "amber")}


class SimSensor:
    def __init__(self, send: Callable[[dict[str, Any]], None], where: Callable[[], Point],
                 clock_ms: Callable[[], int], rng: random.Random | None = None) -> None:
        self._send = send
        self._where = where
        self._ms = clock_ms
        self._rng = rng or random.Random()

        self.led = "off"
        self.duty = {"blue": 60, "amber": 40}
        self.gain = "64x"
        self.sensor_ok = True
        self.grid: dict[str, list[str]] | None = full_grid()  # a calibration is stored at boot
        self.calibrating = False

        self._job: Job | None = None
        self._wait = 0.0
        self._reading_seq = 0
        self._test_seq = 0

    # ---- state ----

    @property
    def busy(self) -> bool:
        return self._job is not None

    def has_point(self, led: str, gain: str, duty: int) -> bool:
        """A usable calibration point for this setting (between two steps: both neighbours)."""
        if self.grid is None or duty < 10:
            return False
        row = self.grid[led][p.GAINS.index(gain)]
        lo, hi = math.floor(duty / 10) - 1, math.ceil(duty / 10) - 1
        return row[lo] == "o" and row[hi] == "o"

    def cal_match(self) -> bool:
        return self.has_point("blue", self.gain, self.duty["blue"]) and self.has_point("amber", self.gain, self.duty["amber"])

    def state_msg(self) -> dict[str, Any]:
        return {
            "t": p.SENSOR, "led": self.led, "duty": dict(self.duty), "busy": self.busy,
            "calibrating": self.calibrating, "cal": self.grid is not None, "cal_match": self.cal_match(),
            "gain": self.gain, "atime": ATIME, "astep": ASTEP, "fs": FS, "sensor_ok": self.sensor_ok,
        }

    def hello(self) -> None:
        """After the boat's hello: the state, and the stored calibration's summary."""
        self._send(self.state_msg())
        if self.grid is not None:
            self._send(self._cal_summary("stored", self.grid))

    # ---- commands ----

    def command(self, cmd: str, msg: dict[str, Any], *, on_mission: bool, armed: bool) -> str | None:
        """One sensor command. Returns None (accepted) or the "why" of a refusal."""
        if cmd == p.S_GET:
            self._send(self.state_msg())
            self._send_stored_cal()
            return None
        if on_mission:
            return p.WHY_ON_MISSION  # the boat measures on its own during a mission
        if cmd == p.S_ABORT:
            self.abort()
            return None
        if self.busy:
            return p.WHY_BUSY
        if cmd == p.S_LED:
            if msg.get("led") not in p.LEDS:
                return p.WHY_BAD
            self.led = msg["led"]
        elif cmd == p.S_SET:
            why = self._set(msg)
            if why:
                return why
        elif cmd == p.S_READ:
            if not self.sensor_ok:
                return p.WHY_NO_SENSOR
            duty = self.duty.get(self.led, 0)
            self._send_reading("single", self.led, duty, self._counts(self.led, duty, CLEAN), None)
            return None  # a reading, no state
        elif cmd in (p.S_TEST, p.S_CAL):
            if armed:
                return p.WHY_ARMED  # no long sensor work while the boat may be started
            if not self.sensor_ok:
                return p.WHY_NO_SENSOR
            if cmd == p.S_TEST:
                self._start(self._sample_job(self._rng.choice(BENCH_SAMPLES)))
            else:
                self.calibrating = True
                self._start(self._cal_job())
            return None
        else:
            return p.WHY_UNKNOWN
        self._send(self.state_msg())
        return None

    def _set(self, msg: dict[str, Any]) -> str | None:
        gain = msg.get("gain")
        duties = {led: msg.get("duty_" + led) for led in ("blue", "amber")}
        if gain is None and all(v is None for v in duties.values()):
            return p.WHY_BAD
        if gain is not None and gain not in p.GAINS:
            return p.WHY_BAD
        for v in duties.values():
            if v is not None and not (isinstance(v, int) and not isinstance(v, bool) and 0 <= v <= 100):
                return p.WHY_BAD
        if gain is not None:
            self.gain = gain
        for led, v in duties.items():
            if v is not None:
                self.duty[led] = v
        return None

    def sample(self) -> bool:
        """The boat takes a sample on its own (on a mission). False when the sensor is busy."""
        if self.busy or not self.sensor_ok:
            return False
        lat, lon = self._where()
        self._start(self._sample_job(water_at(lat, lon)))
        return True

    def abort(self) -> None:
        """Stop a running test / calibration at once: no test, detect or cal, LEDs off."""
        if self._job is None:
            return
        self._job = None
        self.calibrating = False
        self.led = "off"
        self._send(self.state_msg())

    # ---- time ----

    def advance(self, seconds: float) -> None:
        """`seconds` of simulated time have passed: run the job's due steps."""
        while self._job is not None:
            if self._wait > seconds:
                self._wait -= seconds
                return
            seconds -= self._wait
            try:
                self._wait = next(self._job)
            except StopIteration:
                self._job = None
                self.calibrating = False
                self.led = "off"
                self._send(self.state_msg())

    def _start(self, job: Job) -> None:
        self._job, self._wait = job, 0.0
        self.led = "off"
        self._send(self.state_msg())

    # ---- jobs ----

    def _sequence(self, duty_blue: int, duty_amber: int, water: Water, phase_s: float) -> Generator[float, None, dict[str, list[int]]]:
        """dark, blue, dark, amber: one reading per phase."""
        phases: dict[str, list[int]] = {}
        for phase, led, duty in (("dark1", "off", 0), ("blue", "blue", duty_blue), ("dark2", "off", 0), ("amber", "amber", duty_amber)):
            self.led = led
            yield phase_s
            phases[phase] = self._counts(led, duty, water)
            self._send_reading("test", led, duty, phases[phase], phase)
        self.led = "off"
        return phases

    def _sample_job(self, water: Water) -> Job:
        db, da = self.duty["blue"], self.duty["amber"]
        phases = yield from self._sequence(db, da, water, TEST_PHASE_S)
        seq, sat = self._send_test("sample", phases, db, da, run=1, runs=1, **{"pass": 0})
        state, reason, why = self._judge(water, db, da, sat)
        votes: Counter[str] = Counter({vote_of(state, reason): 1})
        if state not in ("cyano", "uncertain") or reason in ("not_calibrated", "no_cal_point", "low_reflection"):
            self._send_detect(seq, state, reason, why | run_info(1, 1, 0, state, reason), votes)
            return
        runs = 1 + len(SWEEP_DUTIES)  # the boat checks again at other LED duties
        self._send_detect(seq, "confirm", "", why | run_info(1, runs, 0, state, reason), votes, run=1, runs=runs)
        for i, d in enumerate(SWEEP_DUTIES):
            run, pass_ = i + 2, 1 if i < len(SWEEP_DUTIES) // 2 else 2
            phases = yield from self._sequence(d, d, water, TEST_PHASE_S)
            seq, sat = self._send_test("sample", phases, d, d, run=run, runs=runs, **{"pass": pass_})
            st, rs, why = self._judge(water, d, d, sat)
            votes[vote_of(st, rs)] += 1
            info = why | run_info(run, runs, pass_, st, rs)
            if run < runs:
                self._send_detect(seq, "confirm", "", info, votes, run=run, runs=runs)
            else:
                final, final_reason = final_answer(votes, runs)
                self._send_detect(seq, final, final_reason, info, votes)

    def _cal_job(self) -> Job:
        saved_gain = self.gain
        steps = len(p.GAINS) * len(p.CAL_DUTIES)
        grid = {led: [["-"] * len(p.CAL_DUTIES) for _ in p.GAINS] for led in ("blue", "amber")}
        try:
            for gi, gain in enumerate(p.GAINS):
                both_saturated = False
                for di, duty in enumerate(p.CAL_DUTIES):
                    if both_saturated:  # known without measuring
                        grid["blue"][gi][di] = grid["amber"][gi][di] = "s"
                        continue
                    self.gain = gain
                    phases = yield from self._sequence(duty, duty, CLEAN, CAL_PHASE_S)
                    step = gi * len(p.CAL_DUTIES) + di + 1
                    self._send_test("cal", phases, duty, duty, step=step, steps=steps, run=1, runs=1,
                                    pct=round(100 * (step - 1) / steps))
                    for led in ("blue", "amber"):
                        status = point_status(led, gain, duty)
                        grid[led][gi][di] = status
                        self._send(self._calpt(led, gain, duty, status))
                    both_saturated = grid["blue"][gi][di] == grid["amber"][gi][di] == "s"
        finally:
            self.gain = saved_gain
        self.grid = {led: ["".join(row) for row in rows] for led, rows in grid.items()}
        self.calibrating = False
        self._send(self._cal_summary("run", self.grid))

    # ---- canned data ----

    def _counts(self, led: str, duty: int, water: Water) -> list[int]:
        g = GAIN_FACTOR[self.gain]
        light = BLUE_LIGHT if led == "blue" else AMBER_LIGHT if led == "amber" else (0,) * 10
        ch = [(d + c * duty / 100) * g for d, c in zip(DARK, light)]
        k = duty / 100 * g
        if led == "blue":
            ch[F8] += 3000 * water.algae * k + 800 * water.bloom * k
        elif led == "amber":
            ch[F8] += 4000 * water.bloom * k
            ch[F7] += 1500 * water.bloom * k
        return [max(0, min(FS, round(c * self._rng.uniform(0.98, 1.02)))) for c in ch]

    def _judge(self, water: Water, db: int, da: int, sat: bool) -> tuple[str, str, dict[str, Any]]:
        """The canned answer for one run: (state, reason, why). Not a detection algorithm."""
        if self.grid is None:
            return "uncertain", "not_calibrated", {"cal": False}
        if not (self.has_point("blue", self.gain, db) and self.has_point("amber", self.gain, da)):
            return "uncertain", "no_cal_point", {"cal": True}
        if sat:
            return "uncertain", "saturated", {"cal": True}
        j = self._rng.uniform(0.9, 1.1)
        why = {
            "chl_amber": round(water.bloom * 400 * j), "chl_amber_min": CHL_AMBER_MIN,
            "chl_blue": round(water.algae * 150 * j), "chl_blue_min": CHL_BLUE_MIN,
            "pc_amber": round(water.bloom * 120 * j),
            "refl_blue": self._rng.randint(85, 100), "refl_amber": self._rng.randint(85, 100),
            "move_blue": self._rng.randint(0, 4), "move_amber": self._rng.randint(0, 4), "cal": True,
        }
        if abs(why["chl_amber"] - CHL_AMBER_MIN) <= CHL_AMBER_MIN * 0.1:
            return "uncertain", "near_threshold", why
        if why["chl_amber"] > CHL_AMBER_MIN:
            return "cyano", "", why
        return ("algae" if why["chl_blue"] > CHL_BLUE_MIN else "clear"), "", why

    # ---- messages ----

    def _send_reading(self, src: str, led: str, duty: int, ch: list[int], phase: str | None) -> None:
        self._reading_seq += 1
        msg: dict[str, Any] = {"t": p.READING, "seq": self._reading_seq, "ms": self._ms(), "src": src}
        if phase:
            msg["phase"] = phase
        msg |= {"led": led, "duty": duty if led != "off" else 0, "gain": self.gain, "fs": FS,
                "sat": [int(c >= SAT_LEVEL) for c in ch], "ch": ch}
        self._send(msg)

    def _send_test(self, kind: str, phases: dict[str, list[int]], db: int, da: int, **extra: Any) -> tuple[int, bool]:
        self._test_seq += 1
        sat = any(c >= SAT_LEVEL for ch in phases.values() for c in ch)
        diff = lambda a, b: [x - y for x, y in zip(phases[a], phases[b])]  # noqa: E731
        msg: dict[str, Any] = {"t": p.TEST, "seq": self._test_seq, "ms": self._ms(), "kind": kind, **extra,
                               "gain": self.gain, "fs": FS, "duty": {"blue": db, "amber": da}, "n": 4, "sat": sat,
                               **phases, "diff_blue": diff("blue", "dark1"), "diff_amber": diff("amber", "dark2")}
        self._send(msg)
        return self._test_seq, sat

    def _send_detect(self, test_seq: int, state: str, reason: str, why: dict[str, Any],
                     votes: Counter[str], *, run: int = 0, runs: int = 0) -> None:
        if state == "confirm":
            label = f"Checking: run {run} of {runs}"
        elif state == "uncertain":
            label = "Uncertain: " + reason.replace("_", " ")
            why = why | {"reason": reason}
        else:
            label = LABELS[state]
        lat, lon = self._where()
        self._send({"t": p.DETECT, "ms": self._ms(), "test_seq": test_seq, "state": state, "label": label,
                    "why": why, "votes": {k: votes[k] for k in ("clear", "algae", "cyano", "near", "invalid")},
                    "lat": round(lat, 6), "lon": round(lon, 6)})

    def _calpt(self, led: str, gain: str, duty: int, status: str) -> dict[str, Any]:
        names = {"o": "ok", "s": "saturated", "w": "weak", "a": "ambient_light", "u": "unstable", "-": "none"}
        light = BLUE_LIGHT if led == "blue" else AMBER_LIGHT
        g = GAIN_FACTOR[gain]
        msg: dict[str, Any] = {"t": p.CALPT, "led": led, "gain": gain, "duty": duty, "status": names[status]}
        if status == "o":
            msg["min_pct"] = CHL_BLUE_MIN if led == "blue" else CHL_AMBER_MIN
        msg["blank"] = [min(FS, round(c * duty / 100 * g)) for c in light]
        msg["sd"] = [max(1, round(c * duty / 100 * g * 0.01)) for c in light]
        return msg

    def _send_stored_cal(self) -> None:
        """Like the bench's `k`: every measured point, then the summary."""
        if self.grid is None:
            return
        for led in ("blue", "amber"):
            for gi, gain in enumerate(p.GAINS):
                for di, duty in enumerate(p.CAL_DUTIES):
                    self._send(self._calpt(led, gain, duty, self.grid[led][gi][di]))
        self._send(self._cal_summary("stored", self.grid))

    def _cal_summary(self, src: str, grid: dict[str, list[str]]) -> dict[str, Any]:
        usable = {led: sum(row.count("o") for row in rows) for led, rows in grid.items()}
        ok = usable["blue"] > 0 and usable["amber"] > 0
        total = len(p.GAINS) * len(p.CAL_DUTIES) * 2
        return {
            "t": p.CAL, "src": src, "ok": ok, "reason": "" if ok else "led_not_seen",
            "label": f"Calibration {'passed' if ok else 'failed'}: {usable['blue'] + usable['amber']} of {total} points usable",
            "saved": ok, "runs": 1, "fs": FS, "gains": list(p.GAINS), "duties": list(p.CAL_DUTIES),
            "usable": usable, "blue": grid["blue"], "amber": grid["amber"],
        }


def run_info(run: int, runs: int, pass_: int, state: str, reason: str) -> dict[str, Any]:
    info: dict[str, Any] = {"run": run, "runs": runs, "pass": pass_, "run_state": state}
    if reason:
        info["run_reason"] = reason
    return info


def vote_of(state: str, reason: str) -> str:
    if state in ("cyano", "algae", "clear"):
        return state
    return "near" if reason == "near_threshold" else "invalid"


def final_answer(votes: Counter[str], runs: int) -> tuple[str, str]:
    """The sweep's final answer from the votes (the bench rule, canned here)."""
    answered = runs - votes["invalid"]
    if answered < runs / 2:
        return "uncertain", "few_valid"
    groups = {"cyano": votes["cyano"], "no": votes["clear"] + votes["algae"], "near": votes["near"]}
    best = max(groups, key=lambda k: groups[k])
    if groups[best] / answered < 0.67:
        return "uncertain", "inconsistent"
    if best == "cyano":
        return "cyano", ""
    if best == "near":
        return "uncertain", "near_threshold"
    return ("algae" if votes["algae"] > votes["clear"] else "clear"), ""
