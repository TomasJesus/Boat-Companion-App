"""The simulated sensor through the boat: commands, refusals, tests, confirmation runs,
calibration (PROTOCOL.md section 9)."""

import pytest

import protocol as p
from sim import sensor as s

from conftest import square_route
from test_sim_boat import Boat


@pytest.fixture
def boat():
    return Boat()


def of(boat, t):
    return [m for m in boat.sent if m["t"] == t]


def test_the_state_has_the_library_status_fields(boat):
    boat.command(p.S_GET)
    state = of(boat, p.SENSOR)[-1]
    assert set(state) == {"t", "found", "busy", "testing", "calibrating", "cal_pct", "cal_stored", "cal_ok",
                          "led", "led_pct", "gain", "pct", "fs"}
    assert (state["gain"], state["pct"], state["cal_ok"]) == (s.DEFAULT_GAIN, 50, True)


def test_led_and_settings_change_the_reported_state(boat):
    assert boat.command(p.S_LED, led="blue", pct=30)["ok"]
    assert (of(boat, p.SENSOR)[-1]["led"], of(boat, p.SENSOR)[-1]["led_pct"]) == ("blue", 30)
    assert boat.command(p.S_SET, gain=8, pct=40)["ok"]
    state = of(boat, p.SENSOR)[-1]
    assert (state["gain"], state["pct"]) == (8, 40)


@pytest.mark.parametrize(("cmd", "fields"), [
    (p.S_LED, {"led": "green", "pct": 50}), (p.S_LED, {"led": "blue", "pct": 101}),
    (p.S_SET, {"gain": 11}), (p.S_SET, {"gain": "64x"}), (p.S_SET, {"pct": 5}), (p.S_SET, {}),
])
def test_bad_values_are_refused_and_change_nothing(boat, cmd, fields):
    assert boat.command(cmd, **fields)["why"] == p.WHY_BAD
    assert (boat.sensor.gain, boat.sensor.pct, boat.sensor.led) == (s.DEFAULT_GAIN, 50, "off")


def test_a_single_reading_has_ten_channels_in_full_scale(boat):
    boat.command(p.S_LED, led="blue", pct=60)
    assert boat.command(p.S_READ)["ok"]
    r = of(boat, p.READING)[-1]
    assert (r["src"], r["phase"], r["led"], r["led_pct"]) == ("single", "", "blue", 60)
    assert len(r["ch"]) == 10 and len(r["sat"]) == 10 and all(0 <= c <= r["fs"] for c in r["ch"])


def test_a_clean_test_is_one_run_then_a_sample(boat):
    boat.sensor._rng.choice = lambda seq: s.BENCH_SAMPLES[0]  # clean water: no confirmation
    assert boat.command(p.S_TEST)["ok"]
    assert of(boat, p.SENSOR)[-1]["testing"] is True
    boat.run_seconds(5)
    assert [r["phase"] for r in of(boat, p.READING)] == ["dark1", "blue", "dark2", "amber"]
    (srun,) = of(boat, p.SRUN)
    assert (srun["run"], srun["runs"], srun["pass"], srun["says"]) == (1, 1, 0, "clear")
    assert all(len(srun[k]) == 10 for k in ("dark1", "blue", "dark2", "amber"))
    (sample,) = of(boat, p.SAMPLE)
    assert (sample["says"], sample["n"], sample["runs"], sample["fix"]) == ("clear", 1, 1, True)
    assert {"lat", "lon", "text", "reason", "cyano", "cyano_min", "algae", "back", "runs_cyano", "dur"} <= set(sample)
    assert of(boat, p.SENSOR)[-1]["busy"] is False


def test_cyanobacteria_are_checked_again_by_confirmation_runs(boat):
    boat.sensor._rng.choice = lambda seq: s.BENCH_SAMPLES[2]  # a bloom
    boat.command(p.S_TEST)
    boat.run_seconds(30)
    runs = of(boat, p.SRUN)
    assert [r["run"] for r in runs] == list(range(1, 10))
    assert runs[0]["runs"] == 1 and all(r["runs"] == 9 for r in runs[1:])
    assert [r["pass"] for r in runs] == [0, 1, 1, 1, 1, 2, 2, 2, 2]
    (sample,) = of(boat, p.SAMPLE)
    assert sample["says"] == "cyano" and sample["runs"] == 9 and sample["runs_cyano"] >= 6


def test_readings_are_thinned_to_four_per_second(boat):
    boat.command(p.S_CAL)  # 0.1 s phases: 10 readings per second, at most 4 go out
    boat.run_seconds(10)
    assert 30 <= len(of(boat, p.READING)) <= 41


def test_busy_refuses_other_commands_until_stopped(boat):
    boat.command(p.S_TEST)
    assert boat.command(p.S_LED, led="blue", pct=50)["why"] == p.WHY_BUSY
    assert boat.command(p.S_STOP)["ok"]
    boat.run_seconds(30)
    assert not of(boat, p.SRUN) and not of(boat, p.SAMPLE)  # stopped: no result
    assert boat.command(p.S_LED, led="blue", pct=50)["ok"]


def test_sensor_commands_are_refused_while_armed(boat):
    assert boat.upload(square_route())["ok"]
    assert boat.command(p.ARM)["ok"]
    for cmd, fields in ((p.S_LED, {"led": "off", "pct": 0}), (p.S_READ, {}), (p.S_TEST, {}),
                        (p.S_CAL, {}), (p.S_STOP, {}), (p.S_SET, {"gain": 3})):
        assert boat.command(cmd, **fields)["why"] == p.WHY_ARMED, cmd
    assert boat.command(p.S_GET)["ok"]


def test_a_missing_sensor_is_reported(boat):
    boat.sensor.found = False
    assert boat.command(p.S_TEST)["why"] == p.WHY_NO_SENSOR
    assert boat.command(p.S_READ)["why"] == p.WHY_NO_SENSOR


def test_the_boat_samples_on_its_own_during_a_mission(boat):
    boat.cruise_speed = 0.1  # slow, so the mission lasts
    boat.settings["smp_m"] = 3
    assert boat.upload(square_route())["ok"]
    boat.command(p.ARM)
    boat.command(p.START)
    boat.run_seconds(55)  # 5.5 m: one sample at 3 m
    sample = of(boat, p.SAMPLE)[-1]
    assert abs(sample["lat"] - boat.lat) < 0.001
    assert boat.telemetry()["smp"] >= 1


def test_estop_stops_sensor_work(boat):
    boat.command(p.S_TEST)
    boat.command(p.ESTOP)
    assert of(boat, p.SENSOR)[-1]["busy"] is False
    boat.run_seconds(30)
    assert not of(boat, p.SAMPLE)


def test_calibration_reports_progress_and_a_summary(boat):
    assert boat.command(p.S_CAL)["ok"]
    assert of(boat, p.SENSOR)[-1]["calibrating"] is True
    boat.run_seconds(200)
    pcts = [m["cal_pct"] for m in of(boat, p.SENSOR) if m["calibrating"]]
    assert pcts == sorted(pcts) and pcts[-1] == 100
    summary = of(boat, p.CAL)[-1]
    assert summary["ok"] is True and summary["stored"] and len(summary["blue"]) == len(p.GAINS)
    assert all(len(row) == len(p.POWERS) for row in summary["blue"] + summary["amber"])
    assert not of(boat, p.SAMPLE)  # a calibration gives no result
    state = of(boat, p.SENSOR)[-1]
    assert state["calibrating"] is False and state["cal_stored"] is True and state["gain"] == s.DEFAULT_GAIN


def test_get_sends_every_calibration_point_then_the_summary(boat):
    assert boat.command(p.S_GET)["ok"]
    points = of(boat, p.CALPT)
    assert len(points) == 2 * len(p.GAINS) * len(p.POWERS)
    assert {"led", "gain", "pct", "status", "min", "blank", "noise"} <= set(points[0])
    assert boat.sent[-1]["t"] == p.CAL and "ok" not in boat.sent[-1]  # ok only after a calibration


def test_cal_ok_needs_usable_points_at_the_current_settings(boat):
    assert boat.sensor.cal_ok()
    boat.command(p.S_SET, gain=10, pct=100)  # far into saturation
    assert of(boat, p.SENSOR)[-1]["cal_ok"] is False


def test_every_sensor_message_fits_in_a_line(boat):
    boat.command(p.S_CAL)
    boat.run_seconds(200)
    boat.sensor._rng.choice = lambda seq: s.BENCH_SAMPLES[2]
    boat.command(p.S_TEST)
    boat.run_seconds(30)
    boat.command(p.S_GET)
    # the boat encodes with the 768-byte limit, which raises for a longer line
    assert of(boat, p.SRUN) and of(boat, p.CALPT)


def test_a_confirmation_of_runs_near_the_threshold_stays_uncertain(boat):
    # 9 runs, all near the threshold: no run said clear, so the test must not say clear
    sensor = boat.sensor
    assert sensor._final({}, 9, 9, 0, 0, s.CLEAN) == ("uncertain", "near_threshold")
    assert sensor._final({}, 9, 9, 7, 1, s.CLEAN)[0] == "cyano"
    assert sensor._final({}, 9, 9, 0, 8, s.CLEAN)[0] in ("clear", "algae")
