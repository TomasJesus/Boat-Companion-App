import { describe, expect, it } from "vitest";
import { MAX_FENCE_CORNERS } from "../api/protocol";
import { goodPlan } from "../test/fixtures";
import { fenceEdgesCross } from "./checks";
import { proposeFence } from "./fence";
import { centroid, distance, insidePolygon, toXY } from "./geo";
import { sequence } from "./model";

describe("geofence proposal", () => {
  it("is empty without points", () => {
    expect(proposeFence([], 20)).toEqual([]);
  });

  it("contains every point with at least the margin, and does not cross itself", () => {
    const points = sequence(goodPlan());
    const fence = proposeFence(points, 20);
    expect(fence.length).toBeGreaterThanOrEqual(3);
    expect(fence.length).toBeLessThanOrEqual(MAX_FENCE_CORNERS);
    const ref = centroid(points);
    const xy = fence.map((p) => toXY(p, ref));
    expect(fenceEdgesCross(xy)).toBe(false);
    for (const p of points) {
      expect(insidePolygon(toXY(p, ref), xy)).toBe(true);
      for (const c of fence) expect(distance(p, c)).toBeGreaterThanOrEqual(19.9);
    }
  });

  it("stays within the corner limit for a long route", () => {
    const points = Array.from({ length: 50 }, (_, i) => [54.91 + Math.sin(i) * 0.003, 9.78 + i * 0.0004] as [number, number]);
    expect(proposeFence(points, 20).length).toBeLessThanOrEqual(MAX_FENCE_CORNERS);
  });
});
