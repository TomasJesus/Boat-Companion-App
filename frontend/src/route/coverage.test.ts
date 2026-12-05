import { describe, expect, it } from "vitest";
import type { LatLon } from "../api/protocol";
import { coverArea } from "./coverage";
import { bearing, distance, fromXY, toXY } from "./geo";

const REF: LatLon = [54.911, 9.785];
const at = (x: number, y: number) => fromXY([x, y], REF);
// 100 m wide (east), 60 m tall (north)
const RECT = [at(0, 0), at(100, 0), at(100, 60), at(0, 60)];

/** Leg directions folded to 0–180° (a line driven either way has one direction). */
const legDirections = (pts: LatLon[]) => pts.slice(1).map((p, i) => Math.round(bearing(pts[i], p)) % 180);

function noRepeats(pts: LatLon[]): boolean {
  return pts.slice(1).every((p, i) => distance(pts[i], p) >= 0.5);
}

describe("coverArea", () => {
  it("covers a rectangle with lines along its long side", () => {
    const c = coverArea(RECT, { spacing: 10 });
    expect(c.lines).toBe(6);
    expect(c.points).toHaveLength(12);
    expect(c.convex).toBe(true);
    expect(distance(c.points[0], c.points[1])).toBeCloseTo(100, 0); // edge to edge
    expect(distance(c.points[1], c.points[2])).toBeCloseTo(10, 0); // lines 10 m apart
  });

  it("keeps every point on or inside the area, half a spacing from the sides", () => {
    for (const p of coverArea(RECT, { spacing: 7 }).points) {
      const [x, y] = toXY(p, REF);
      expect(x).toBeGreaterThan(-0.01);
      expect(x).toBeLessThan(100.01);
      expect(y).toBeGreaterThan(1.99); // 9 lines over 60 m: (60 - 8 * 7) / 2 = 2 m from the side
      expect(y).toBeLessThan(58.01);
    }
  });

  it("starts at the corner nearest the start point and alternates direction", () => {
    const c = coverArea(RECT, { spacing: 20, from: at(105, 65) }); // near the top right corner
    expect(distance(c.points[0], at(100, 50))).toBeLessThan(1);
    expect(distance(c.points[1], at(0, 50))).toBeLessThan(1);
    expect(distance(c.points[2], at(0, 30))).toBeLessThan(1);
  });

  it("drives the pattern again for every pass, back from where it ended", () => {
    const one = coverArea(RECT, { spacing: 20 });
    const two = coverArea(RECT, { spacing: 20, passes: 2 });
    expect(two.lines).toBe(2 * one.lines);
    expect(two.points).toHaveLength(2 * one.points.length - 1); // the turning point once
    expect(two.points[one.points.length]).toEqual(one.points[one.points.length - 2]);
    expect(noRepeats(two.points)).toBe(true);
  });

  it("criss-crosses at 90°, then 45°, then 135°", () => {
    const dirs = (crossings: number) => new Set(legDirections(coverArea(RECT, { spacing: 20, crossings }).points));
    // along each line: 90° (east-west) only; the short steps between lines are 0° (north-south)
    expect(dirs(1)).toEqual(new Set([90, 0]));
    const two = coverArea(RECT, { spacing: 20, crossings: 2 });
    expect(two.lines).toBe(3 + 5); // 60 m tall: 3 lines; 100 m wide: 5 lines
    expect(noRepeats(two.points)).toBe(true);
    const three = legDirections(coverArea(RECT, { spacing: 20, crossings: 3 }).points);
    expect(three.some((d) => Math.abs(d - 45) <= 1 || Math.abs(d - 135) <= 1)).toBe(true);
  });

  it("gives one line when the area is narrower than the spacing", () => {
    const c = coverArea([at(0, 0), at(50, 0), at(50, 4), at(0, 4)], { spacing: 10 });
    expect(c.lines).toBe(1);
    expect(c.points).toHaveLength(2);
  });

  it("notices a concave area", () => {
    const L = [at(0, 0), at(60, 0), at(60, 20), at(20, 20), at(20, 60), at(0, 60)];
    expect(coverArea(L, { spacing: 10 }).convex).toBe(false);
  });

  it("needs three corners and a positive spacing", () => {
    expect(coverArea(RECT.slice(0, 2), { spacing: 10 }).points).toEqual([]);
    expect(coverArea(RECT, { spacing: 0 }).points).toEqual([]);
  });
});
