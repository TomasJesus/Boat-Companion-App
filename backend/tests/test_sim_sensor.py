"""The simulated sensor through the boat: commands, refusals, tests, the sweep, calibration."""

import random

import pytest

import protocol as p
from sim import sensor as s
from sim.boat import SAMPLE_EVERY_S

from conftest import square_route
from test_sim_boat import Boat


@pytest.fixture
def boat():
    b = Boat()
    b.sensor._rng = random.Random(1)
    return b


def of(boat, t):
    return [m for m in boat.sent if m["t"] == t]


def test_led_and_settings_change_the_reported_state(boat):
    assert boat.command(p.S_LED, led="blue")["ok"]
    assert of(boat, p.SENSOR)[-1]["led"] == "blue"
    assert boat.command(p.S_SET, gain="128x", duty_blue=30)["ok"]
    state = of(boat, p.SENSOR)[-1]
    assert (state["gain"], state["duty"]) == ("128x", {"blue": 30, "amber": 40})


def test_bad_values_are_refused_and_change_nothing(boat):
    assert boat.command(p.S_LED, led="green")["why"] == p.WHY_BAD
    assert boat.command(p.S_SET, gain="3x")["why"] == p.WHY_BAD
    assert boat.command(p.S_SET, duty_amber=150)["why"] == p.WHY_BAD
    assert boat.command(p.S_SET)["why"] == p.WHY_BAD
    assert boat.sensor.gain == "64x" and boat.sensor.duty == {"blue": 60, "amber": 40}


def test_a_single_reading_has_ten_channels_in_full_scale(boat):
    boat.command(p.S_LED, led="blue")
    assert boat.command(p.S_READ)["ok"]
    r = of(boat, p.READING)[-1]
    assert r["src"] == "single" and r["led"] == "blue" and len(r["ch"]) == 10 and len(r["sat"]) == 10
    assert all(0 <= c <= r["fs"] for c in r["ch"])


def test_a_test_sends_four_readings_a_test_and_a_detect(boat):
    boat.sensor._rng.choice = lambda seq: s.BENCH_SAMPLES[0]  # clean water: no sweep
    assert boat.command(p.S_TEST)["ok"]
    assert of(boat, p.SENSOR)[-1]["busy"] is True
    boat.run_seconds(5)
    assert [r["phase"] for r in of(boat, p.READING)] == ["dark1", "blue", "dark2", "amber"]
    test, detect = of(boat, p.TEST)[-1], of(boat, p.DETECT)[-1]
    assert test["kind"] == "sample" and detect["test_seq"] == test["seq"]
    assert detect["state"] == "clear" and "lat" in detect and "lon" in detect
    assert of(boat, p.SENSOR)[-1]["busy"] is False


def test_cyanobacteria_are_checked_again_by_a_sweep(boat):
    boat.sensor._rng.choice = lambda seq: s.BENCH_SAMPLES[2]  # a bloom
    boat.command(p.S_TEST)
    boat.run_seconds(30)
    detects = of(boat, p.DETECT)
    assert len(detects) == 1 + len(s.SWEEP_DUTIES)
    assert all(d["state"] == "confirm" for d in detects[:-1])
    assert detects[-1]["state"] == "cyano" and sum(detects[-1]["votes"].values()) == len(detects)


def test_busy_refuses_other_commands_until_aborted(boat):
    boat.command(p.S_TEST)
    assert boat.command(p.S_LED, led="blue")["why"] == p.WHY_BUSY
    assert boat.command(p.S_ABORT)["ok"]
    boat.run_seconds(30)
    assert not of(boat, p.TEST) and not of(boat, p.DETECT)  # aborted: no result
    assert boat.command(p.S_LED, led="blue")["ok"]


def test_long_sensor_work_is_refused_while_armed_and_everything_on_a_mission(boat):
    assert boat.upload(square_route())["ok"]
    assert boat.command(p.ARM)["ok"]
    assert boat.command(p.S_TEST)["why"] == p.WHY_ARMED
    assert boat.command(p.S_LED, led="amber")["ok"]  # an LED check is fine while waiting
    assert boat.command(p.START)["ok"]
    for cmd in (p.S_LED, p.S_READ, p.S_TEST, p.S_CAL, p.S_ABORT):
        assert boat.command(cmd, led="off")["why"] == p.WHY_ON_MISSION
    assert boat.command(p.S_GET)["ok"]


def test_the_boat_samples_on_its_own_during_a_mission(boat):
    boat.cruise_speed = 0.1  # slow, so the mission lasts
    assert boat.upload(square_route())["ok"]
    boat.command(p.ARM)
    boat.command(p.START)
    boat.run_seconds(SAMPLE_EVERY_S + 5)
    assert of(boat, p.TEST) and of(boat, p.DETECT)


def test_estop_stops_sensor_work(boat):
    boat.command(p.S_TEST)
    boat.command(p.ESTOP)
    assert of(boat, p.SENSOR)[-1]["busy"] is False
    boat.run_seconds(30)
    assert not of(boat, p.DETECT)


def test_calibration_reports_progress_points_and_a_summary(boat):
    assert boat.command(p.S_CAL)["ok"]
    assert of(boat, p.SENSOR)[-1]["calibrating"] is True
    boat.run_seconds(200)
    tests = of(boat, p.TEST)
    assert tests and all(t["kind"] == "cal" for t in tests)
    assert [t["pct"] for t in tests] == sorted(t["pct"] for t in tests)
    assert len(of(boat, p.CALPT)) == 2 * len(tests)
    summary = of(boat, p.CAL)[-1]
    assert summary["src"] == "run" and summary["ok"] and len(summary["blue"]) == len(p.GAINS)
    assert not of(boat, p.DETECT)  # a calibration gives no detection
    state = of(boat, p.SENSOR)[-1]
    assert state["calibrating"] is False and state["cal"] is True and state["gain"] == "64x"


def test_get_sends_the_stored_calibration(boat):
    assert boat.command(p.S_GET)["ok"]
    assert len(of(boat, p.CALPT)) == 2 * len(p.GAINS) * len(p.CAL_DUTIES)
    assert of(boat, p.CAL)[-1]["src"] == "stored"


def test_cal_match_needs_usable_points_at_the_current_settings(boat):
    assert boat.sensor.cal_match()
    boat.command(p.S_SET, gain="512x", duty_blue=100)  # far into saturation
    assert of(boat, p.SENSOR)[-1]["cal_match"] is False


def test_every_sensor_message_fits_in_a_line(boat):
    boat.command(p.S_CAL)
    boat.run_seconds(200)
    boat.command(p.S_TEST)
    boat.run_seconds(30)
    boat.command(p.S_GET)
    # encode() raises for a line over MAX_LINE, so getting here means they all fit
    assert boat.sent
