import { describe, expect, it } from "vitest";
import type { LatLon } from "../../api/protocol";
import type { RunSample } from "../../api/runs";
import { fromXY } from "../../route/geo";
import { HEAT, heatColour, heatGrid, heatPoints, type HeatGrid } from "./heatmap";

const REF: LatLon = [54.91, 9.78];
const at = (x: number, y: number) => fromXY([x, y], REF);

function sample(lat: number | null, lon: number | null, why: Record<string, unknown>): RunSample {
  return { test_seq: 1, ms: 0, lat, lon, state: "clear", label: "", why };
}

/** The grid cell that holds a point (row 0 = north). */
function cell(g: HeatGrid, p: LatLon): number {
  const c = Math.floor(((p[1] - g.west) / (g.east - g.west)) * g.cols);
  const r = Math.floor(((g.north - p[0]) / (g.north - g.south)) * g.rows);
  return r * g.cols + c;
}

describe("heat map", () => {
  it("uses only samples with a position, a signal and the boat's threshold", () => {
    const pts = heatPoints([
      sample(...REF, { chl_amber: 150, chl_amber_min: 100 }),
      sample(null, null, { chl_amber: 150, chl_amber_min: 100 }),
      sample(...REF, { cal: false }),
      sample(...REF, { chl_amber: 150, chl_amber_min: 0 }),
    ]);
    expect(pts).toEqual([{ at: REF, v: 1.5 }]);
  });

  it("keeps the boat's value at a sample and blends between two", () => {
    const a = at(0, 0);
    const b = at(100, 0);
    const g = heatGrid([{ at: a, v: 0 }, { at: b, v: 2 }])!;
    expect(g.v[cell(g, a)]).toBeLessThan(0.2);
    expect(g.v[cell(g, b)]).toBeGreaterThan(1.8);
    expect(g.v[cell(g, at(50, 0))]).toBeCloseTo(1, 1);
    expect(g.a[cell(g, a)]).toBe(1);
  });

  it("draws nothing far from every sample or outside the geofence", () => {
    const g = heatGrid([{ at: at(0, 0), v: 1 }])!;
    expect(g.a[0]).toBe(0); // a corner: further than the reach
    const fence = [at(-20, -20), at(20, -20), at(20, 20), at(-20, 20)];
    const cut = heatGrid([{ at: at(0, 0), v: 1 }], fence)!;
    expect(cut.a[cell(cut, at(0, 0))]).toBe(1);
    expect(cut.a[cell(cut, at(40, 0))]).toBe(0); // within reach but outside the fence
    expect(heatGrid([])).toBeNull();
  });

  it("colours none blue, the boat's threshold grey and the top red", () => {
    expect(heatColour(0)).toEqual([28, 126, 214]);
    expect(heatColour(1)).toEqual([241, 243, 245]);
    expect(heatColour(HEAT.top)).toEqual([224, 49, 49]);
    expect(heatColour(10)).toEqual(heatColour(HEAT.top));
  });
});
