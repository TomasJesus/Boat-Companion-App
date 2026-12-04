// Geometry for the route editor. Routes are a few hundred metres across, so a flat local
// projection (metres east / north of a reference point) is accurate enough for the checks
// and the geofence proposal. Distances shown to the user use the haversine formula.

import type { LatLon } from "../api/protocol";

const R = 6_371_000; // mean Earth radius, metres
const RAD = Math.PI / 180;

export type XY = [x: number, y: number];

/** Great-circle distance in metres. */
export function distance(a: LatLon, b: LatLon): number {
  const dLat = (b[0] - a[0]) * RAD;
  const dLon = (b[1] - a[1]) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * RAD) * Math.cos(b[0] * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial bearing from a to b, degrees 0–360 (0 = north). */
export function bearing(a: LatLon, b: LatLon): number {
  const y = Math.sin((b[1] - a[1]) * RAD) * Math.cos(b[0] * RAD);
  const x = Math.cos(a[0] * RAD) * Math.sin(b[0] * RAD) - Math.sin(a[0] * RAD) * Math.cos(b[0] * RAD) * Math.cos((b[1] - a[1]) * RAD);
  return (Math.atan2(y, x) / RAD + 360) % 360;
}

/** Metres east (x) and north (y) of ref. */
export function toXY(p: LatLon, ref: LatLon): XY {
  return [(p[1] - ref[1]) * RAD * R * Math.cos(ref[0] * RAD), (p[0] - ref[0]) * RAD * R];
}

export function fromXY(q: XY, ref: LatLon): LatLon {
  return [ref[0] + q[1] / (R * RAD), ref[1] + q[0] / (R * RAD * Math.cos(ref[0] * RAD))];
}

function cross(o: XY, a: XY, b: XY): number {
  return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
}

function onSegment(p: XY, q: XY, r: XY): boolean {
  // q lies on segment p-r, given that p, q, r are collinear
  return Math.min(p[0], r[0]) <= q[0] && q[0] <= Math.max(p[0], r[0]) && Math.min(p[1], r[1]) <= q[1] && q[1] <= Math.max(p[1], r[1]);
}

/** Do segments a-b and c-d meet (crossing or touching)? */
export function segmentsIntersect(a: XY, b: XY, c: XY, d: XY): boolean {
  const eps = 1e-9;
  const d1 = cross(c, d, a);
  const d2 = cross(c, d, b);
  const d3 = cross(a, b, c);
  const d4 = cross(a, b, d);
  if (((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) && ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps))) return true;
  if (Math.abs(d1) <= eps && onSegment(c, a, d)) return true;
  if (Math.abs(d2) <= eps && onSegment(c, b, d)) return true;
  if (Math.abs(d3) <= eps && onSegment(a, c, b)) return true;
  if (Math.abs(d4) <= eps && onSegment(a, d, b)) return true;
  return false;
}

/** Is p inside the polygon (ray casting)? Points exactly on an edge may go either way. */
export function insidePolygon(p: XY, polygon: XY[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Convex hull, counter-clockwise, without collinear points (Andrew's monotone chain). */
export function convexHull(points: XY[]): XY[] {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const lower: XY[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: XY[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

/** Mean of the points: a good projection reference for a small area. */
export function centroid(points: LatLon[]): LatLon {
  const n = points.length || 1;
  return [points.reduce((s, p) => s + p[0], 0) / n, points.reduce((s, p) => s + p[1], 0) / n];
}
