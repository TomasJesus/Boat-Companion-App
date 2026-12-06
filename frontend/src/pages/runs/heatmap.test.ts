import { describe, expect, it } from "vitest";
import type { LatLon } from "../../api/protocol";
import type { RunSample } from "../../api/runs";
import { fromXY } from "../../route/geo";
import { HEAT, baseline, heatColour, heatGrid, heatPoints, solveSPD, type HeatGrid } from "./heatmap";

const REF: LatLon = [54.91, 9.78];
const at = (x: number, y: number) => fromXY([x, y], REF);

function sample(lat: number | null, lon: number | null, fields: Partial<RunSample>): RunSample {
  return { n: 1, ms: 0, lat, lon, fix: true, says: "clear", text: "", reason: "", cyano: null, cyano_min: null, algae: null, back: null, runs: null, runs_cyano: null, dur: null, ...fields };
}

/** The grid cell that holds a point (row 0 = north). */
function cell(g: HeatGrid, p: LatLon): number {
  const c = Math.floor(((p[1] - g.west) / (g.east - g.west)) * g.cols);
  const r = Math.floor(((g.north - p[0]) / (g.north - g.south)) * g.rows);
  return r * g.cols + c;
}

const FENCE = [at(-300, -300), at(300, -300), at(300, 300), at(-300, 300)];

describe("heat map", () => {
  it("uses only samples with a position, a signal and the boat's threshold", () => {
    const pts = heatPoints([
      sample(...REF, { cyano: 150, cyano_min: 100 }),
      sample(null, null, { cyano: 150, cyano_min: 100 }),
      sample(...REF, {}),
      sample(...REF, { cyano: 150, cyano_min: 0 }),
    ]);
    expect(pts).toEqual([{ at: REF, v: 1.5 }]);
  });

  it("solves a small linear system", () => {
    const x = solveSPD(Float64Array.from([4, 2, 2, 3]), Float64Array.from([10, 8]), 2);
    expect(x[0]).toBeCloseTo(1.75);
    expect(x[1]).toBeCloseTo(1.5);
  });

  it("settles at the run's low level away from samples", () => {
    expect(baseline([0.1, 0.2, 0.3, 3, 4])).toBeCloseTo(0.2);
    expect(baseline([2, 3])).toBe(1); // never above the threshold
  });

  it("passes near the boat's values and fills the gap between two hot samples", () => {
    const clear = [at(-200, 0), at(-150, 100), at(0, -200), at(200, 100), at(150, -150)].map((p) => ({ at: p, v: 0.1 }));
    const g = heatGrid([...clear, { at: at(0, 0), v: 3 }, { at: at(40, 0), v: 3 }], FENCE)!;
    expect(g.v[cell(g, at(0, 0))]).toBeGreaterThan(2.3);
    expect(g.v[cell(g, at(20, 0))]).toBeGreaterThan(2.3); // one hotspot, not two
    expect(g.v[cell(g, at(-200, 0))]).toBeLessThan(0.3);
    expect(g.v[cell(g, at(-280, -280))]).toBeCloseTo(0.1, 1); // far away: the clear level
  });

  it("makes no rings around clear samples", () => {
    const g = heatGrid([{ at: at(0, 0), v: 0.1 }, { at: at(60, 0), v: 0.1 }, { at: at(0, 60), v: 0.1 }, { at: at(200, 200), v: 3 }], FENCE)!;
    for (const p of [at(0, 0), at(30, 0), at(-100, -100)]) expect(g.v[cell(g, p)]).toBeLessThan(0.2);
  });

  it("colours the whole geofence and nothing outside it", () => {
    const g = heatGrid([{ at: at(0, 0), v: 1 }], [at(-50, -50), at(50, -50), at(0, 50)])!;
    expect(g.inside[cell(g, at(0, -40))]).toBe(1); // far from the sample, still drawn
    expect(g.inside[cell(g, at(-45, 45))]).toBe(0); // outside the triangle
    expect(heatGrid([])).toBeNull();
  });

  it("goes from blue through green and yellow to red", () => {
    const [r0, , b0] = heatColour(0);
    const [rm, gm, bm] = heatColour(HEAT.top / 2);
    const [r1, , b1] = heatColour(HEAT.top);
    expect(b0).toBeGreaterThan(r0);
    expect(gm).toBeGreaterThan(bm);
    expect(gm).toBeGreaterThan(150);
    expect(rm).toBeGreaterThan(50);
    expect(r1).toBeGreaterThan(b1 + 100);
    expect(heatColour(10)).toEqual(heatColour(HEAT.top));
  });
});
