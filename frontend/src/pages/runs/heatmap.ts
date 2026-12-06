// Heat map of the boat's cyanobacteria signal between its samples (PLAN.md 4.6, M12).
// A VISUALISATION, not measurements: only the dots are what the boat measured. The surface is
// a smooth fit through the boat's cyano / cyano_min (simple kriging with a Gaussian
// covariance, as in geostatistics). Away from samples it settles at the run's low (clear)
// level, so only places with signal stand out. The app judges nothing: the scale's middle is
// the boat's own threshold.

import type { LatLon } from "../../api/protocol";
import type { RunSample } from "../../api/runs";
import { fromXY, insidePolygon, toXY, type XY } from "../../route/geo";

/** One sample's signal as a share of the boat's threshold (1 = at the threshold). */
export interface HeatPoint {
  at: LatLon;
  v: number;
}

export const HEAT = {
  range: 45, // m: how far one sample's influence reaches (Gaussian length scale)
  smooth: 0.15, // lets the surface pass near, not exactly through, noisy samples
  margin: 100, // m around the samples when there is no geofence
  cells: 220, // grid cells along the longer side
  top: 2, // the scale ends at 2× the threshold
  maxPoints: 400, // more samples are merged into small squares first
};

/** Samples with a position and the boat's signal + threshold; others are left out. */
export function heatPoints(samples: RunSample[]): HeatPoint[] {
  const out: HeatPoint[] = [];
  for (const s of samples) {
    const sig = s.cyano;
    const min = s.cyano_min;
    if (typeof s.lat === "number" && typeof s.lon === "number" && typeof sig === "number" && typeof min === "number" && min > 0 && Number.isFinite(sig)) {
      out.push({ at: [s.lat, s.lon], v: sig / min });
    }
  }
  return out;
}

/** The level far from any sample: the run's lower quartile, never above the threshold. */
export function baseline(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return Math.min(1, sorted[Math.floor((sorted.length - 1) / 4)] ?? 0);
}

type Pt = { xy: XY; v: number };

/** Average samples that fall in the same square, growing the square until few enough remain. */
function merge(pts: Pt[], max: number): Pt[] {
  let size = 5;
  let out = pts;
  while (out.length > max) {
    const bins = new Map<string, { x: number; y: number; v: number; n: number }>();
    for (const p of pts) {
      const k = `${Math.round(p.xy[0] / size)},${Math.round(p.xy[1] / size)}`;
      const b = bins.get(k) ?? { x: 0, y: 0, v: 0, n: 0 };
      bins.set(k, { x: b.x + p.xy[0], y: b.y + p.xy[1], v: b.v + p.v, n: b.n + 1 });
    }
    out = [...bins.values()].map((b) => ({ xy: [b.x / b.n, b.y / b.n] as XY, v: b.v / b.n }));
    size *= 2;
  }
  return out;
}

/** Solve A x = b for a symmetric positive definite A (Cholesky). A is n × n, row-major. */
export function solveSPD(a: Float64Array, b: Float64Array, n: number): Float64Array {
  const l = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let sum = a[i * n + j];
      for (let k = 0; k < j; k++) sum -= l[i * n + k] * l[j * n + k];
      l[i * n + j] = i === j ? Math.sqrt(Math.max(sum, 1e-12)) : sum / l[j * n + j];
    }
  }
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let sum = b[i];
    for (let k = 0; k < i; k++) sum -= l[i * n + k] * y[k];
    y[i] = sum / l[i * n + i];
  }
  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let sum = y[i];
    for (let k = i + 1; k < n; k++) sum -= l[k * n + i] * x[k];
    x[i] = sum / l[i * n + i];
  }
  return x;
}

export interface HeatGrid {
  north: number; // bounds, degrees
  south: number;
  west: number;
  east: number;
  cols: number;
  rows: number; // row 0 is the north edge
  v: Float32Array; // value per cell (signal / threshold)
  inside: Uint8Array; // 1 where the map is drawn (inside the geofence)
}

/** The interpolated grid over the geofence (or the samples + a margin), null without points. */
export function heatGrid(points: HeatPoint[], fence: LatLon[] = [], o = HEAT): HeatGrid | null {
  if (!points.length) return null;
  const ref = points[0].at;
  const pts = merge(points.map((p) => ({ xy: toXY(p.at, ref), v: p.v })), o.maxPoints);
  const ring: XY[] = fence.length >= 3 ? fence.map((f) => toXY(f, ref)) : [];
  const m = baseline(pts.map((p) => p.v));

  // Fit: weights w with (K + smooth·I) w = v − m; K = Gaussian covariance between samples.
  const n = pts.length;
  const cov = (d2: number) => Math.exp(-d2 / (2 * o.range * o.range));
  const k = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const dx = pts[i].xy[0] - pts[j].xy[0];
      const dy = pts[i].xy[1] - pts[j].xy[1];
      k[i * n + j] = cov(dx * dx + dy * dy) + (i === j ? o.smooth : 0);
    }
  }
  const w = solveSPD(k, Float64Array.from(pts, (p) => p.v - m), n);

  // The area: the geofence, or the samples with a margin.
  const corners = ring.length ? ring : pts.map((p) => p.xy);
  const pad = ring.length ? 0 : o.margin;
  const x0 = Math.min(...corners.map((q) => q[0])) - pad;
  const x1 = Math.max(...corners.map((q) => q[0])) + pad;
  const y0 = Math.min(...corners.map((q) => q[1])) - pad;
  const y1 = Math.max(...corners.map((q) => q[1])) + pad;
  const size = Math.max(x1 - x0, y1 - y0, 1) / o.cells;
  const cols = Math.max(1, Math.ceil((x1 - x0) / size));
  const rows = Math.max(1, Math.ceil((y1 - y0) / size));
  const v = new Float32Array(cols * rows);
  const inside = new Uint8Array(cols * rows);
  const reach = 4 * o.range; // beyond this a sample adds nothing visible

  for (let r = 0; r < rows; r++) {
    const y = y1 - (r + 0.5) * size;
    for (let c = 0; c < cols; c++) {
      const x = x0 + (c + 0.5) * size;
      if (ring.length && !insidePolygon([x, y], ring)) continue;
      let f = m;
      for (let i = 0; i < n; i++) {
        const dx = x - pts[i].xy[0];
        const dy = y - pts[i].xy[1];
        if (Math.abs(dx) < reach && Math.abs(dy) < reach) f += w[i] * cov(dx * dx + dy * dy);
      }
      const i = r * cols + c;
      v[i] = Math.max(0, f);
      inside[i] = 1;
    }
  }
  const [south, west] = fromXY([x0, y0], ref);
  const [north, east] = fromXY([x1, y1], ref);
  return { north, south, west, east, cols, rows, v, inside };
}

/** Turbo colour map (Google, polynomial fit), blue → cyan → green → yellow → red. */
function turbo(t: number): [number, number, number] {
  const r = 0.13572138 + t * (4.6153926 + t * (-42.66032258 + t * (132.13108234 + t * (-152.94239396 + t * 59.28637943))));
  const g = 0.09140261 + t * (2.19418839 + t * (4.84296658 + t * (-14.18503333 + t * (4.27729857 + t * 2.82956604))));
  const b = 0.1066733 + t * (12.64194608 + t * (-60.58204836 + t * (110.36276771 + t * (-89.90310912 + t * 27.34824973))));
  return [r, g, b].map((c) => Math.round(255 * Math.max(0, Math.min(1, c)))) as [number, number, number];
}

/** 0 → blue, the boat's threshold → green / yellow, `top` and more → red. */
export function heatColour(v: number, top = HEAT.top): [number, number, number] {
  const t = Math.max(0, Math.min(1, v / top));
  return turbo(0.12 + 0.8 * t); // the ends of Turbo are too dark to read on a map
}

/** The colour scale for the legend. */
export const HEAT_GRADIENT = `linear-gradient(90deg, ${Array.from({ length: 11 }, (_, i) => `rgb(${heatColour((i / 10) * HEAT.top)}) ${i * 10}%`).join(", ")})`;

/** The grid as a picture (one pixel per cell; the browser smooths it when scaled). */
export function paint(grid: HeatGrid): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = grid.cols;
  canvas.height = grid.rows;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(grid.cols, grid.rows);
  for (let i = 0; i < grid.v.length; i++) {
    if (!grid.inside[i]) continue;
    const [r, g, b] = heatColour(grid.v[i]);
    img.data.set([r, g, b, 255], i * 4);
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}
