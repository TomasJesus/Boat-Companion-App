import { describe, expect, it } from "vitest";
import { E, goodPlan, S, W1, W2 } from "../test/fixtures";
import { edit, emptyPlan, matchesBoatRoute, round6, routeOnBoat, sequence, sequenceLabels, toUpload } from "./model";

describe("plan model", () => {
  it("lists the points in driving order with labels", () => {
    const plan = goodPlan();
    expect(sequence(plan)).toEqual([S, W1, W2, E]);
    expect(sequenceLabels(plan)).toEqual(["S", "1", "2", "E"]);
    expect(sequenceLabels({ ...plan, start: null })).toEqual(["1", "2", "E"]);
  });

  it("edits without changing the old plan", () => {
    const plan = goodPlan();
    const swapped = edit.swapWaypoints(plan, 0, 1);
    expect(swapped.wp).toEqual([W2, W1]);
    expect(plan.wp).toEqual([W1, W2]);
    expect(edit.swapWaypoints(plan, 1, 2)).toBe(plan); // out of range: unchanged
    expect(edit.insertWaypoint(plan, 1, S).wp).toEqual([W1, S, W2]);
    expect(edit.deleteWaypoint(plan, 0).wp).toEqual([W2]);
  });

  it("builds the upload only from a complete plan", () => {
    expect(() => toUpload(emptyPlan())).toThrow();
    expect(toUpload(goodPlan()).wp).toEqual([W1, W2]);
  });

  it("recognises the route on the boat after rounding", () => {
    const plan = goodPlan();
    const onBoat = { id: "r1", start: round6(plan.start!), wp: plan.wp.map(round6), end: round6(plan.end!), fence: plan.fence.map(round6) };
    expect(matchesBoatRoute(plan, onBoat)).toBe(true);
    expect(matchesBoatRoute(edit.moveWaypoint(plan, 0, [54.912, 9.783]), onBoat)).toBe(false);
    expect(matchesBoatRoute(plan, null)).toBe(false);
  });

  it("draws the boat's route only while the boat holds it", () => {
    const plan = goodPlan();
    const onBoat = { id: "r1", start: S, wp: [W1], end: E, fence: plan.fence };
    expect(routeOnBoat(onBoat, "r1", plan)).toBe(onBoat);
    expect(routeOnBoat(onBoat, undefined, plan)).toBe(onBoat); // no telemetry yet
    expect(routeOnBoat(onBoat, "r2", plan)?.id).toBe(""); // another route: fall back to the plan
    expect(routeOnBoat(null, null, emptyPlan())).toBeNull();
  });
});
