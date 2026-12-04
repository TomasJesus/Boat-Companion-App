import { describe, expect, it } from "vitest";
import type { EstopInfo } from "../api/envelopes";
import type { Telemetry } from "../api/protocol";
import { tel } from "../test/fixtures";
import { armButton, disarmButton, estopLabel, initialView, startButton, uploadButton, viewAfter } from "./rules";
import { initialState, type AppState } from "./store";

const NOW = 100_000;

function boat(fields: Partial<Telemetry> = {}, extra: Partial<AppState> = {}): AppState {
  return { ...initialState(), socket: "open", linkConnected: true, tel: tel(fields), telPcMs: NOW - 500, ...extra };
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

  it("waits for a pending E-STOP", () => {
    const estop: EstopInfo = { state: "sending", id: 1, attempts: 1, since_ms: null };
    expect(armButton(boat({ route: "r1" }, { estop }), NOW, true).reason).toMatch(/E-STOP/);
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

  it("says when it cannot reach the boat", () => {
    expect(estopLabel({ ...idle, state: "unreachable" }, true, false, NOW)).toMatchObject({ title: "E-STOP PENDING", look: "unreachable" });
    expect(estopLabel(idle, true, false, NOW)).toMatchObject({ look: "nolink", sub: "boat out of reach" });
    expect(estopLabel(idle, false, false, NOW).sub).toMatch(/app offline/);
    expect(estopLabel(idle, true, true, NOW)).toMatchObject({ title: "E-STOP", look: "ready" });
  });
});
