import { describe, expect, it } from "vitest";
import type { EstopInfo } from "../api/envelopes";
import type { Telemetry } from "../api/protocol";
import { tel } from "../test/fixtures";
import { ESTOP_CONFIRMED_SHOW_MS, NO_FIX_OPTION_MS, noFixOption, downloadButton, runsListButton, sensorButtons, armButton, disarmButton, estopLabel, initialView, missionOutcome, startButton, uploadButton, viewAfter } from "./rules";
import { emptySensor, reduceSensor } from "./sensor";
import { initialState, type AppState } from "./store";

const NOW = 100_000;

function boat(fields: Partial<Telemetry> = {}, extra: Partial<AppState> = {}): AppState {
  return { ...initialState(), socket: "open", linkConnected: true, session: { state: "ready", why: null }, tel: tel(fields), telPcMs: NOW - 500, ...extra };
}

describe("upload button", () => {
  it("needs passing checks, a live disarmed boat and no upload running", () => {
    expect(uploadButton(boat(), NOW, true).enabled).toBe(true);
    expect(uploadButton(boat(), NOW, false).reason).toMatch(/checks/);
    expect(uploadButton(boat({ arm: "armed" }), NOW, true).enabled).toBe(false);
    expect(uploadButton(boat({}, { telPcMs: NOW - 10_000 }), NOW, true).reason).toMatch(/fresh/);
    expect(uploadButton(boat({}, { upload: { route: "r", state: "sending", done: 0, total: 2, why: null } }), NOW, true).enabled).toBe(false);
  });
});

describe("arm button", () => {
  it("is one click once this route is on a live, disarmed boat", () => {
    expect(armButton(boat({ route: "r1" }), NOW, true).enabled).toBe(true);
  });

  it("is off without a route, with another route, when armed or stale", () => {
    expect(armButton(boat({ route: null }), NOW, true).reason).toMatch(/no route/);
    expect(armButton(boat({ route: "r1" }), NOW, false).reason).toMatch(/upload this plan/);
    expect(armButton(boat({ route: "r1", arm: "armed" }), NOW, true).enabled).toBe(false);
    expect(armButton(boat({ route: "r1" }, { linkConnected: false }), NOW, true).enabled).toBe(false);
    expect(armButton(boat({ route: "r1" }, { socket: "closed" }), NOW, true).enabled).toBe(false);
  });

  it("needs a signed-in session and a working SD card", () => {
    expect(armButton(boat({ route: "r1" }, { session: { state: "starting", why: null } }), NOW, true).reason).toMatch(/signing in/);
    expect(armButton(boat({ route: "r1" }, { session: { state: "failed", why: "bad_key" } }), NOW, true).reason).toMatch(/bad_key/);
    expect(armButton(boat({ route: "r1", sd: false }), NOW, true).reason).toMatch(/SD card/);
    expect(startButton(boat({ arm: "armed", mode: "ready", sd: false }), NOW).enabled).toBe(false);
  });

  it("waits for a pending E-STOP", () => {
    const estop: EstopInfo = { state: "sending", id: 1, attempts: 1, since_ms: null };
    expect(armButton(boat({ route: "r1" }, { estop }), NOW, true).reason).toMatch(/E-STOP/);
  });
});

describe("arm without GPS fix", () => {
  it("is offered only after a no_fix refusal, while disarmed and connected, for 30 s", () => {
    expect(noFixOption(boat(), NOW, null)).toBe(false);
    expect(noFixOption(boat(), NOW, NOW - 1000)).toBe(true);
    expect(noFixOption(boat(), NOW, NOW - NO_FIX_OPTION_MS - 1)).toBe(false);
    expect(noFixOption(boat({ arm: "armed" }), NOW, NOW - 1000)).toBe(false);
    expect(noFixOption(boat({}, { linkConnected: false }), NOW, NOW - 1000)).toBe(false);
  });
});

describe("start button", () => {
  it("only once the boat reports armed and ready", () => {
    expect(startButton(boat({ arm: "armed", mode: "ready" }), NOW).enabled).toBe(true);
    expect(startButton(boat({ arm: "disarmed" }), NOW).reason).toMatch(/arm the boat/);
    expect(startButton(boat({ arm: "armed", mode: "mission" }), NOW).enabled).toBe(false);
    expect(startButton(boat({ arm: "armed", mode: "ready" }, { telPcMs: NOW - 5000 }), NOW).enabled).toBe(false);
  });
});

describe("disarm button", () => {
  it("is on whenever the connected boat reports armed, even with old data", () => {
    expect(disarmButton(boat({ arm: "armed", mode: "mission" }, { telPcMs: NOW - 60_000 })).enabled).toBe(true);
    expect(disarmButton(boat({ arm: "disarmed" })).enabled).toBe(false);
    expect(disarmButton(boat({ arm: "armed" }, { linkConnected: false })).enabled).toBe(false);
  });
});

describe("mission view", () => {
  it("opens on Live when the boat is armed", () => {
    expect(initialView("armed")).toBe("live");
    expect(initialView("disarmed")).toBe("plan");
    expect(initialView(undefined)).toBe("plan");
  });

  it("switches to Live when the boat reports ARMED, and never back by itself", () => {
    expect(viewAfter("plan", "disarmed", "armed")).toBe("live");
    expect(viewAfter("live", "armed", "disarmed")).toBe("live");
    // switched back by hand while armed: stays on Plan until the next arming
    expect(viewAfter("plan", "armed", "armed")).toBe("plan");
  });
});

describe("E-STOP label", () => {
  const idle: EstopInfo = { state: "idle", id: null, attempts: 0, since_ms: null };

  it("shows what the boat confirmed, not what was sent", () => {
    expect(estopLabel({ ...idle, state: "sending", attempts: 3 }, true, true, NOW)).toMatchObject({ title: "E-STOP SENT", look: "sending" });
    expect(estopLabel({ ...idle, state: "confirmed", since_ms: NOW - 2000 }, true, true, NOW)).toMatchObject({ title: "E-STOP CONFIRMED", look: "confirmed" });
    expect(estopLabel({ ...idle, state: "confirmed", since_ms: NOW - 2000 }, true, true, NOW).sub).toContain("2.0 s ago");
  });

  it("shows CONFIRMED for a few seconds, then STOPPED", () => {
    const at = (age: number) => estopLabel({ ...idle, state: "confirmed", since_ms: NOW - age }, true, true, NOW);
    expect(at(ESTOP_CONFIRMED_SHOW_MS - 1).look).toBe("confirmed");
    expect(at(ESTOP_CONFIRMED_SHOW_MS + 1)).toMatchObject({ title: "STOPPED", sub: "", look: "stopped" });
    expect(estopLabel({ ...idle, state: "confirmed" }, true, true, NOW).look).toBe("stopped"); // no time known
  });

  it("says when it cannot reach the boat", () => {
    expect(estopLabel({ ...idle, state: "unreachable" }, true, false, NOW)).toMatchObject({ title: "E-STOP PENDING", look: "unreachable" });
    expect(estopLabel(idle, true, false, NOW)).toMatchObject({ look: "nolink", sub: "boat out of reach" });
    expect(estopLabel(idle, false, false, NOW).sub).toMatch(/app offline/);
    expect(estopLabel(idle, true, true, NOW)).toMatchObject({ title: "E-STOP", look: "ready" });
  });
});

describe("mission outcome", () => {
  it("shows how the boat stopped, until it is armed again", () => {
    const end = (what: string, text = "") => ({ missionEnd: { what, text, pcMs: NOW } });
    expect(missionOutcome(boat({ mode: "idle" }, end("mission_done")))).toMatchObject({ title: "MISSION COMPLETE", look: "good" });
    expect(missionOutcome(boat({ mode: "stopped" }, end("estop")))).toMatchObject({ title: "STOPPED BY E-STOP", look: "bad" });
    expect(missionOutcome(boat({ mode: "stopped" }, end("fence")))?.title).toMatch(/GEOFENCE/);
    expect(missionOutcome(boat({ mode: "idle" }, end("disarmed")))).toMatchObject({ look: "warn" });
    expect(missionOutcome(boat({ mode: "stopped" }, end("stopped", "no GPS")))).toMatchObject({ title: "STOPPED BY THE BOAT", look: "bad" });
    expect(missionOutcome(boat({ mode: "stopped" }, end("stopped", "no GPS")))?.sub).toContain("no GPS");
    expect(missionOutcome(boat({ arm: "armed", mode: "ready" }, end("estop")))).toBeNull();
  });

  it("uses the boat's mode when the event was missed", () => {
    expect(missionOutcome(boat({ mode: "stopped" }))).toMatchObject({ title: "STOPPED" });
    expect(missionOutcome(boat({ mode: "idle" }))).toBeNull();
  });
});

describe("sensor buttons", () => {
  const sensor = (fields = {}) => reduceSensor(emptySensor(), { t: "sensor", found: true, busy: false, testing: false, calibrating: false, cal_pct: 0, cal_stored: true, cal_ok: true, led: "off", led_pct: 0, gain: 7, pct: 50, fs: 18000, ...fields });

  it("follow the sensor state the boat reports", () => {
    const idle = sensorButtons(boat({}, { sensor: sensor() }), NOW);
    expect(idle.test.enabled && idle.led.enabled && idle.cal.enabled).toBe(true);
    expect(idle.stop.enabled).toBe(false);
    const busy = sensorButtons(boat({}, { sensor: sensor({ busy: true, calibrating: true }) }), NOW);
    expect(busy.test.reason).toMatch(/calibration/);
    expect(busy.stop.enabled).toBe(true);
  });

  it("are off on a mission (the boat samples on its own) and without a link", () => {
    const mission = sensorButtons(boat({ arm: "armed", mode: "mission" }, { sensor: sensor() }), NOW);
    expect(mission.led.enabled || mission.test.enabled || mission.stop.enabled).toBe(false);
    expect(mission.get.enabled).toBe(true);
    expect(sensorButtons(boat({}, { sensor: sensor(), linkConnected: false }), NOW).get.enabled).toBe(false);
  });

  it("need a working sensor to measure", () => {
    const broken = sensorButtons(boat({}, { sensor: sensor({ found: false }) }), NOW);
    expect(broken.read.reason).toMatch(/not working/);
    expect(broken.led.enabled).toBe(true);
  });
});

describe("run download buttons", () => {
  it("need a live link and allow one download at a time", () => {
    expect(downloadButton(boat(), NOW).enabled).toBe(true);
    expect(runsListButton(boat(), NOW).enabled).toBe(true);
    expect(downloadButton(boat({}, { linkConnected: false }), NOW).reason).toMatch(/not connected/);
    expect(runsListButton(boat({}, { telPcMs: NOW - 10_000 }), NOW).enabled).toBe(false);
    const busy = boat({}, { download: { run: "r1", state: "sending", got: 3, total: 9, why: null } });
    expect(downloadButton(busy, NOW).reason).toMatch(/running/);
    expect(downloadButton(boat({ arm: "armed", mode: "mission" }), NOW).enabled).toBe(true); // the boat decides
  });
});
