// Heat map of the boat's cyanobacteria signal between its samples (PLAN.md 4.6, stretch).
// A VISUALISATION, not measurements: only the dots are what the boat measured. The picture in
// between is inverse-distance weighting (IDW) of the boat's chl_amber / chl_amber_min, faded
// out away from the samples and cut to the geofence. The app judges nothing: no thresholds of
// its own, the scale's midpoint is the boat's own threshold.

import type { LatLon } from "../../api/protocol";
import type { RunSample } from "../../api/runs";
import { fromXY, insidePolygon, toXY, type XY } from "../../route/geo";

/** One sample's signal as a share of the boat's threshold (1 = at the threshold). */
export interface HeatPoint {
  at: LatLon;
  v: number;
}

export const HEAT = {
  power: 2, // IDW: weight = 1 / distance^power
  reach: 80, // m: nothing is drawn further than this from a sample
  solid: 30, // m: fully drawn this close to a sample, fading out to `reach`
  cells: 160, // grid cells along the longer side
  top: 2, // the scale ends at 2× the threshold
};

/** Samples with a position and the boat's signal + threshold; others are left out. */
export function heatPoints(samples: RunSample[]): HeatPoint[] {
  const out: HeatPoint[] = [];
  for (const s of samples) {
    const sig = s.why.chl_amber;
    const min = s.why.chl_amber_min;
    if (typeof s.lat === "number" && typeof s.lon === "number" && typeof sig === "number" && typeof min === "number" && min > 0 && Number.isFinite(sig)) {
      out.push({ at: [s.lat, s.lon], v: sig / min });
    }
  }
  return out;
}

export interface HeatGrid {
  north: number; // bounds, degrees
  south: number;
  west: number;
  east: number;
  cols: number;
  rows: number; // row 0 is the north edge
  v: Float32Array; // value per cell (signal / threshold)
  a: Float32Array; // 0..1: how much of the cell is drawn
}

/** The interpolated grid, or null without points. `fence` (optional) cuts it to the water. */
export function heatGrid(points: HeatPoint[], fence: LatLon[] = [], o = HEAT): HeatGrid | null {
  if (!points.length) return null;
  const ref = points[0].at;
  const pts = points.map((p) => ({ xy: toXY(p.at, ref), v: p.v }));
  const ring: XY[] = fence.length >= 3 ? fence.map((f) => toXY(f, ref)) : [];
  const xs = pts.map((p) => p.xy[0]);
  const ys = pts.map((p) => p.xy[1]);
  const x0 = Math.min(...xs) - o.reach;
  const x1 = Math.max(...xs) + o.reach;
  const y0 = Math.min(...ys) - o.reach;
  const y1 = Math.max(...ys) + o.reach;
  const size = Math.max(x1 - x0, y1 - y0) / o.cells;
  const cols = Math.max(1, Math.ceil((x1 - x0) / size));
  const rows = Math.max(1, Math.ceil((y1 - y0) / size));
  const v = new Float32Array(cols * rows);
  const a = new Float32Array(cols * rows);

  for (let r = 0; r < rows; r++) {
    const y = y1 - (r + 0.5) * size;
    for (let c = 0; c < cols; c++) {
      const x = x0 + (c + 0.5) * size;
      if (ring.length && !insidePolygon([x, y], ring)) continue;
      let near = Infinity;
      let sw = 0;
      let swv = 0;
      let exact: number | null = null;
      for (const p of pts) {
        const d = Math.hypot(x - p.xy[0], y - p.xy[1]);
        near = Math.min(near, d);
        if (d < 0.5) exact = p.v;
        const w = 1 / Math.max(d, 0.5) ** o.power;
        sw += w;
        swv += w * p.v;
      }
      if (near > o.reach) continue;
      const i = r * cols + c;
      v[i] = exact ?? swv / sw;
      a[i] = near <= o.solid ? 1 : 1 - (near - o.solid) / (o.reach - o.solid);
    }
  }
  const [south, west] = fromXY([x0, y0], ref);
  const [north, east] = fromXY([x1, y1], ref);
  return { north, south, west, east, cols, rows, v, a };
}

// Diverging scale: blue (no signal) → light grey (the boat's threshold) → red (2× and more).
const LOW: [number, number, number] = [28, 126, 214];
const MID: [number, number, number] = [241, 243, 245];
const HIGH: [number, number, number] = [224, 49, 49];
export const HEAT_GRADIENT = `linear-gradient(90deg, rgb(${LOW}) 0%, rgb(${MID}) 50%, rgb(${HIGH}) 100%)`;

export function heatColour(v: number, top = HEAT.top): [number, number, number] {
  const t = Math.max(0, Math.min(1, v / top)) * 2; // 0..2, 1 = threshold
  const [from, to, k] = t <= 1 ? [LOW, MID, t] : [MID, HIGH, t - 1];
  return [0, 1, 2].map((j) => Math.round(from[j] + (to[j] - from[j]) * k)) as [number, number, number];
}

/** The grid as a picture (one pixel per cell; the browser smooths it when scaled). */
export function paint(grid: HeatGrid): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = grid.cols;
  canvas.height = grid.rows;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(grid.cols, grid.rows);
  for (let i = 0; i < grid.v.length; i++) {
    if (!grid.a[i]) continue;
    const [r, g, b] = heatColour(grid.v[i]);
    img.data.set([r, g, b, Math.round(grid.a[i] * 255)], i * 4);
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}
