// Auto-generated geofence (PLAN.md 4.3): every route point becomes a small polygon that
// contains a circle of radius `margin`; the fence is the convex hull of all their corners.
// Always valid (convex), every route point at least `margin` inside. The user edits it after.

import { MAX_FENCE_CORNERS, type LatLon } from "../api/protocol";
import { centroid, convexHull, fromXY, toXY, type XY } from "./geo";

function hullWithDirections(points: XY[], margin: number, k: number): XY[] {
  const radius = margin / Math.cos(Math.PI / k);
  const around: XY[] = [];
  for (const [x, y] of points) {
    for (let i = 0; i < k; i++) {
      const a = (2 * Math.PI * (i + 0.5)) / k;
      around.push([x + radius * Math.cos(a), y + radius * Math.sin(a)]);
    }
  }
  return convexHull(around);
}

/** Propose a geofence around the points, or [] when there are no points. */
export function proposeFence(points: LatLon[], margin: number): LatLon[] {
  if (points.length === 0) return [];
  const m = Math.max(1, margin);
  const ref = centroid(points);
  const xy = points.map((p) => toXY(p, ref));
  // Fewer directions give fewer corners; the protocol allows at most MAX_FENCE_CORNERS.
  for (const k of [8, 6, 4]) {
    const hull = hullWithDirections(xy, m, k);
    if (hull.length <= MAX_FENCE_CORNERS) return hull.map((q) => fromXY(q, ref));
  }
  return hullWithDirections(xy, m, 4).map((q) => fromXY(q, ref)); // too many: the checks will say so
}
