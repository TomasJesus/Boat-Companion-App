import { describe, expect, it } from "vitest";
import { bearing, convexHull, distance, fromXY, insidePolygon, segmentsIntersect, toXY, type XY } from "./geo";

describe("geo", () => {
  it("measures distance in metres", () => {
    // 0.001° of latitude is about 111 m
    expect(distance([54.91, 9.78], [54.911, 9.78])).toBeCloseTo(111.2, 0);
    expect(distance([54.91, 9.78], [54.91, 9.78])).toBe(0);
  });

  it("gives bearings with 0 = north, clockwise", () => {
    expect(bearing([54.91, 9.78], [54.92, 9.78])).toBeCloseTo(0, 3);
    expect(bearing([54.91, 9.78], [54.91, 9.79])).toBeCloseTo(90, 0);
    expect(bearing([54.91, 9.78], [54.90, 9.78])).toBeCloseTo(180, 3);
    expect(bearing([54.91, 9.78], [54.91, 9.77])).toBeCloseTo(270, 0);
  });

  it("projects to metres and back", () => {
    const ref: [number, number] = [54.91, 9.78];
    const p: [number, number] = [54.912, 9.785];
    const back = fromXY(toXY(p, ref), ref);
    expect(back[0]).toBeCloseTo(p[0], 9);
    expect(back[1]).toBeCloseTo(p[1], 9);
  });

  it("finds crossing and touching segments", () => {
    expect(segmentsIntersect([0, 0], [2, 2], [0, 2], [2, 0])).toBe(true);
    expect(segmentsIntersect([0, 0], [1, 0], [0, 1], [1, 1])).toBe(false);
    expect(segmentsIntersect([0, 0], [1, 0], [1, 0], [2, 1])).toBe(true); // touching counts
  });

  it("tells inside from outside", () => {
    const square: XY[] = [[0, 0], [10, 0], [10, 10], [0, 10]];
    expect(insidePolygon([5, 5], square)).toBe(true);
    expect(insidePolygon([15, 5], square)).toBe(false);
  });

  it("builds a convex hull", () => {
    const hull = convexHull([[0, 0], [10, 0], [5, 5], [10, 10], [0, 10], [5, 2]]);
    expect(hull).toHaveLength(4);
  });
});
