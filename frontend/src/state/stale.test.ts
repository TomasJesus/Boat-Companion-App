import { describe, expect, it } from "vitest";
import { rxTel, statusEnv } from "../test/fixtures";
import { formatAge, isLive, STALE_AFTER_MS, telAge } from "./stale";
import { initialState, reduce } from "./store";

describe("stale data", () => {
  const state = { ...[statusEnv(true), rxTel(10_000)].reduce(reduce, initialState()), socket: "open" as const };

  it("is live while telemetry is fresh", () => {
    expect(telAge(state, 11_000)).toBe(1000);
    expect(isLive(state, 10_000 + STALE_AFTER_MS)).toBe(true);
    expect(isLive(state, 10_001 + STALE_AFTER_MS)).toBe(false);
  });

  it("is never live without the backend or the boat", () => {
    expect(isLive({ ...state, socket: "closed" }, 10_500)).toBe(false);
    expect(isLive({ ...state, linkConnected: false }, 10_500)).toBe(false);
    expect(isLive(initialState(), 0)).toBe(false);
    expect(telAge(initialState(), 0)).toBeNull();
  });

  it("formats ages", () => {
    expect(formatAge(800)).toBe("0.8 s");
    expect(formatAge(42_000)).toBe("42 s");
    expect(formatAge(180_000)).toBe("3 min");
    expect(formatAge(7_200_000)).toBe("2 h");
  });
});
