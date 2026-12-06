import { describe, expect, it } from "vitest";
import { goodPlan, S } from "../test/fixtures";
import { allPass, insideFence, runChecks, stepPasses } from "./checks";
import { emptyPlan, edit } from "./model";

const failing = (plan: Parameters<typeof runChecks>[0]) => runChecks(plan).filter((c) => !c.ok).map((c) => c.id);

describe("route checks", () => {
  it("passes a complete route with its proposed geofence", () => {
    const checks = runChecks(goodPlan());
    expect(allPass(checks)).toBe(true);
    expect(insideFence(goodPlan()).every((x) => x === true)).toBe(true);
  });

  it("fails an empty plan on every step", () => {
    const checks = runChecks(emptyPlan());
    expect(stepPasses(checks, "ends")).toBe(false);
    expect(stepPasses(checks, "route")).toBe(false);
    expect(stepPasses(checks, "fence")).toBe(false);
  });

  it("finds a point repeating the one before", () => {
    const plan = goodPlan();
    expect(failing(edit.insertWaypoint(plan, 0, S))).toContain("repeats");
  });

  it("finds points outside the geofence", () => {
    const plan = edit.addWaypoint(goodPlan(), [54.95, 9.78]);
    expect(failing(plan)).toEqual(expect.arrayContaining(["inside", "legs"]));
    expect(insideFence(plan)).toContain(false);
  });

  it("finds a geofence whose edges cross", () => {
    const plan = goodPlan();
    const [a, b, c, d] = [[54.909, 9.78], [54.913, 9.79], [54.913, 9.78], [54.909, 9.79]] as [number, number][];
    expect(failing({ ...plan, fence: [a, b, c, d] })).toContain("simple");
    expect(insideFence({ ...plan, fence: [a, b, c, d] }).every((x) => x === null)).toBe(true);
  });

  it("needs a waypoint and 3 fence corners, but sets no upper limit (PROTOCOL.md 8)", () => {
    const plan = goodPlan();
    expect(failing({ ...plan, wp: [] })).toContain("wp-count");
    const many = { ...plan, wp: Array.from({ length: 300 }, (_, i) => [54.91 + i * 1e-6, 9.783] as [number, number]) };
    expect(failing(many)).not.toContain("wp-count");
    expect(failing({ ...plan, fence: plan.fence.slice(0, 2) })).toContain("corners");
  });
});
