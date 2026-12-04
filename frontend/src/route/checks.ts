// The checks a route must pass before it can be exported or uploaded (docs/PLAN.md 4.3).
// Geometry of the user's own route only: there is no land / water check. The boat should
// refuse a route that fails the same checks (its own decision).

import { MAX_FENCE_CORNERS, MAX_WAYPOINTS, type LatLon } from "../api/protocol";
import { centroid, distance, insidePolygon, segmentsIntersect, toXY, type XY } from "./geo";
import { sequence, sequenceLabels, type Plan } from "./model";

export type Step = "ends" | "route" | "fence";

export interface Check {
  id: string;
  step: Step;
  ok: boolean;
  text: string; // what passes, or in plain words what is wrong
}

const SAME_POINT_M = 0.5; // two points closer than this are "the same point"

function list(labels: string[]): string {
  return labels.length <= 3 ? labels.join(", ") : `${labels.slice(0, 3).join(", ")} and ${labels.length - 3} more`;
}

function pointName(label: string): string {
  return label === "S" ? "Start" : label === "E" ? "End" : "Waypoint " + label;
}

/** Edges i -> i+1 of a closed polygon cross (non-neighbouring edges meet)? */
export function fenceEdgesCross(fence: XY[]): boolean {
  const n = fence.length;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const neighbours = j === i + 1 || (i === 0 && j === n - 1);
      if (neighbours) continue;
      if (segmentsIntersect(fence[i], fence[(i + 1) % n], fence[j], fence[(j + 1) % n])) return true;
    }
  }
  return false;
}

export function runChecks(plan: Plan): Check[] {
  const checks: Check[] = [];
  const add = (id: string, step: Step, ok: boolean, okText: string, badText: string) =>
    checks.push({ id, step, ok, text: ok ? okText : badText });

  // ---- start / end ----
  const missing = [!plan.start && "start", !plan.end && "end"].filter(Boolean) as string[];
  add("ends", "ends", missing.length === 0, "Start and end are set", `Set the ${missing.join(" and ")} point`);

  // ---- route ----
  add("wp-count", "route", plan.wp.length >= 1 && plan.wp.length <= MAX_WAYPOINTS,
    `${plan.wp.length} waypoint${plan.wp.length === 1 ? "" : "s"} (max ${MAX_WAYPOINTS})`,
    plan.wp.length === 0 ? "Add at least one waypoint" : `${plan.wp.length} waypoints (max ${MAX_WAYPOINTS})`);

  const seq = sequence(plan);
  const labels = sequenceLabels(plan);
  const repeats: string[] = [];
  for (let i = 1; i < seq.length; i++) {
    if (distance(seq[i - 1], seq[i]) < SAME_POINT_M) repeats.push(`${labels[i - 1]}–${labels[i]}`);
  }
  add("repeats", "route", repeats.length === 0, "No point repeats the one before", `Same point twice in a row: ${list(repeats)}`);

  // ---- geofence ----
  const n = plan.fence.length;
  add("corners", "fence", n >= 3 && n <= MAX_FENCE_CORNERS, `Geofence: ${n} corners`,
    n < 3 ? "Geofence needs at least 3 corners" : `Geofence has ${n} corners (max ${MAX_FENCE_CORNERS})`);

  const ref: LatLon = centroid([...seq, ...plan.fence]);
  const fence = plan.fence.map((p) => toXY(p, ref));
  const fenceUsable = n >= 3;
  const crossing = fenceUsable && fenceEdgesCross(fence);
  add("simple", "fence", fenceUsable && !crossing, "Geofence edges do not cross",
    fenceUsable ? "Geofence edges cross each other" : "Geofence edges: needs 3 corners");

  if (!fenceUsable || crossing) {
    add("inside", "fence", false, "", "Points inside the geofence: needs a valid geofence");
    add("legs", "fence", false, "", "Legs inside the geofence: needs a valid geofence");
    return checks;
  }

  const outside = seq.map((p, i) => (insidePolygon(toXY(p, ref), fence) ? null : pointName(labels[i]))).filter((x): x is string => x !== null);
  add("inside", "fence", outside.length === 0, "Every point is inside the geofence",
    `${list(outside)} outside the geofence`);

  const crossingLegs: string[] = [];
  for (let i = 1; i < seq.length; i++) {
    const a = toXY(seq[i - 1], ref);
    const b = toXY(seq[i], ref);
    const hits = fence.some((c, k) => segmentsIntersect(a, b, c, fence[(k + 1) % n]));
    if (hits) crossingLegs.push(`${labels[i - 1]}–${labels[i]}`);
  }
  add("legs", "fence", crossingLegs.length === 0, "No leg crosses the geofence",
    `Leg${crossingLegs.length === 1 ? "" : "s"} ${list(crossingLegs)} cross${crossingLegs.length === 1 ? "es" : ""} the geofence`);

  return checks;
}

/** For each point of sequence(plan): inside the geofence? null when there is no usable fence. */
export function insideFence(plan: Plan): (boolean | null)[] {
  const seq = sequence(plan);
  if (plan.fence.length < 3) return seq.map(() => null);
  const ref = centroid([...seq, ...plan.fence]);
  const fence = plan.fence.map((p) => toXY(p, ref));
  if (fenceEdgesCross(fence)) return seq.map(() => null);
  return seq.map((p) => insidePolygon(toXY(p, ref), fence));
}

export function allPass(checks: Check[]): boolean {
  return checks.every((c) => c.ok);
}

export function stepPasses(checks: Check[], step: Step): boolean {
  return checks.filter((c) => c.step === step).every((c) => c.ok);
}
