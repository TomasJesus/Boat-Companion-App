// "Cover area": lawnmower lines over a polygon, `spacing` metres apart, driven back and forth.
// Base direction = the one needing the fewest lines. Criss-cross adds patterns at +90°, +45°,
// +135°; passes repeat the whole set. Lines run edge to edge: on a concave area a line may
// leave it (the geofence checks still apply).

import type { LatLon } from "../api/protocol";
import { centroid, fromXY, toXY, type XY } from "./geo";

export const MAX_PASSES = 5;
export const CROSS_ANGLES = [0, 90, 45, 135]; // degrees from the base direction, in order
const SAME_POINT_M = 0.5;

export interface CoverOptions {
  spacing: number; // m between lines
  passes?: number; // times the whole pattern is driven (default 1)
  crossings?: number; // directions, 1–4 (default 1: parallel lines only)
  from?: LatLon | null; // start: the first line begins at the corner nearest it
  to?: LatLon | null; // end: the last pattern ends near it
}

export interface Coverage {
  points: LatLon[]; // the waypoints, in driving order
  lines: number;
  convex: boolean;
}

function rotate([x, y]: XY, a: number): XY {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [x * c - y * s, x * s + y * c];
}

const dist = (a: XY, b: XY) => Math.hypot(a[0] - b[0], a[1] - b[1]);

function isConvex(poly: XY[]): boolean {
  let sign = 0;
  for (let i = 0; i < poly.length; i++) {
    const [a, b, c] = [poly[i], poly[(i + 1) % poly.length], poly[(i + 2) % poly.length]];
    const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(cross) < 1e-6) continue;
    if (sign === 0) sign = Math.sign(cross);
    else if (Math.sign(cross) !== sign) return false;
  }
  return true;
}

function height(poly: XY[], angle: number): number {
  const ys = poly.map((p) => rotate(p, -angle)[1]);
  return Math.max(...ys) - Math.min(...ys);
}

/** The edge direction (radians) that makes the polygon least tall, i.e. the fewest lines. */
function bestAngle(poly: XY[]): number {
  let best = 0;
  for (let i = 0; i < poly.length; i++) {
    const [a, b] = [poly[i], poly[(i + 1) % poly.length]];
    if (a[0] === b[0] && a[1] === b[1]) continue;
    const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
    if (height(poly, angle) < height(poly, best) - 1e-9) best = angle;
  }
  return best;
}

/** Left and right ends of the horizontal line y across the polygon, or null. */
function crossing(poly: XY[], y: number): [number, number] | null {
  const xs: number[] = [];
  for (let i = 0; i < poly.length; i++) {
    const [a, b] = [poly[i], poly[(i + 1) % poly.length]];
    if ((a[1] <= y && y < b[1]) || (b[1] <= y && y < a[1])) xs.push(a[0] + ((y - a[1]) * (b[0] - a[0])) / (b[1] - a[1]));
  }
  return xs.length >= 2 ? [Math.min(...xs), Math.max(...xs)] : null;
}

/** Parallel lines at `angle`, centred in the polygon (at most spacing / 2 left at the sides). */
function lines(poly: XY[], angle: number, spacing: number): [XY, XY][] {
  const flat = poly.map((p) => rotate(p, -angle)); // lines are horizontal here
  const ys = flat.map((p) => p[1]);
  const [minY, maxY] = [Math.min(...ys), Math.max(...ys)];
  const n = Math.max(1, Math.ceil((maxY - minY) / spacing - 1e-9));
  const offset = (maxY - minY - (n - 1) * spacing) / 2;
  const out: [XY, XY][] = [];
  for (let k = 0; k < n; k++) {
    const y = Math.min(maxY - 1e-6, Math.max(minY + 1e-6, minY + offset + k * spacing));
    const ends = crossing(flat, y);
    if (ends) out.push([rotate([ends[0], y], angle), rotate([ends[1], y], angle)]);
  }
  return out;
}

/** The four ways to drive the lines back and forth (from either side, either end). */
function ways(segments: [XY, XY][]): XY[][] {
  const result: XY[][] = [];
  for (const reverse of [false, true]) {
    for (const flip of [false, true]) {
      const order = reverse ? [...segments].reverse() : segments;
      result.push(order.flatMap(([a, b], k) => ((k % 2 === 0) !== flip ? [a, b] : [b, a])));
    }
  }
  return result;
}

export function coverArea(area: LatLon[], o: CoverOptions): Coverage {
  const passes = Math.max(1, Math.min(MAX_PASSES, Math.round(o.passes ?? 1)));
  const crossings = Math.max(1, Math.min(CROSS_ANGLES.length, Math.round(o.crossings ?? 1)));
  if (area.length < 3 || !(o.spacing > 0)) return { points: [], lines: 0, convex: true };
  const ref = centroid(area);
  const poly = area.map((p) => toXY(p, ref));
  const base = bestAngle(poly);
  const patterns = CROSS_ANGLES.slice(0, crossings).map((deg) => lines(poly, base + (deg * Math.PI) / 180, o.spacing));

  // Each pattern starts at the corner nearest to where the boat is by then.
  const to = o.to ? toXY(o.to, ref) : null;
  let here: XY | null = o.from ? toXY(o.from, ref) : null;
  const path: XY[] = [];
  let count = 0;
  for (let pass = 0; pass < passes; pass++) {
    patterns.forEach((segments, i) => {
      const last = pass === passes - 1 && i === patterns.length - 1;
      const cost = (w: XY[]) => (here ? dist(here, w[0]) : 0) + (last && to ? dist(w[w.length - 1], to) : 0);
      const options = ways(segments).filter((w) => w.length);
      if (!options.length) return;
      const best = options.reduce((a, b) => (cost(b) < cost(a) - 1e-6 ? b : a));
      for (const p of best) {
        if (!path.length || dist(path[path.length - 1], p) >= SAME_POINT_M) path.push(p); // no point twice in a row
      }
      count += segments.length;
      here = path[path.length - 1];
    });
  }
  return { points: path.map((q) => fromXY(q, ref)), lines: count, convex: isConvex(poly) };
}
