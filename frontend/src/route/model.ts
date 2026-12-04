// The route being planned (docs/PLAN.md 4.2): start + ordered waypoints + end + geofence.
// Plans are plain data; the editing helpers return a new plan and never change the old one.

import type { BoatRoute } from "../api/envelopes";
import type { LatLon } from "../api/protocol";
import { distance } from "./geo";

export const DEFAULT_MARGIN = 20; // metres around the route for the proposed geofence

export interface Plan {
  name: string;
  start: LatLon | null;
  end: LatLon | null;
  wp: LatLon[];
  fence: LatLon[];
  margin: number;
}

export function emptyPlan(name = "Route 1"): Plan {
  return { name, start: null, end: null, wp: [], fence: [], margin: DEFAULT_MARGIN };
}

/** The points the boat drives through, in order: start, waypoints, end (missing ends left out). */
export function sequence(plan: Plan): LatLon[] {
  return [...(plan.start ? [plan.start] : []), ...plan.wp, ...(plan.end ? [plan.end] : [])];
}

/** Labels matching sequence(): "S", "1", "2", …, "E". */
export function sequenceLabels(plan: Plan): string[] {
  return [...(plan.start ? ["S"] : []), ...plan.wp.map((_, i) => String(i + 1)), ...(plan.end ? ["E"] : [])];
}

export function routeLength(points: LatLon[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += distance(points[i - 1], points[i]);
  return total;
}

// ---- edits ----

function replaceAt<T>(list: T[], index: number, value: T): T[] {
  return list.map((v, i) => (i === index ? value : v));
}

export const edit = {
  setStart: (plan: Plan, p: LatLon | null): Plan => ({ ...plan, start: p }),
  setEnd: (plan: Plan, p: LatLon | null): Plan => ({ ...plan, end: p }),
  addWaypoint: (plan: Plan, p: LatLon): Plan => ({ ...plan, wp: [...plan.wp, p] }),
  insertWaypoint: (plan: Plan, index: number, p: LatLon): Plan => ({ ...plan, wp: [...plan.wp.slice(0, index), p, ...plan.wp.slice(index)] }),
  moveWaypoint: (plan: Plan, index: number, p: LatLon): Plan => ({ ...plan, wp: replaceAt(plan.wp, index, p) }),
  deleteWaypoint: (plan: Plan, index: number): Plan => ({ ...plan, wp: plan.wp.filter((_, i) => i !== index) }),
  swapWaypoints: (plan: Plan, a: number, b: number): Plan => {
    if (a < 0 || b < 0 || a >= plan.wp.length || b >= plan.wp.length) return plan;
    const wp = [...plan.wp];
    [wp[a], wp[b]] = [wp[b], wp[a]];
    return { ...plan, wp };
  },
  setFence: (plan: Plan, fence: LatLon[]): Plan => ({ ...plan, fence }),
  addCorner: (plan: Plan, p: LatLon): Plan => ({ ...plan, fence: [...plan.fence, p] }),
  insertCorner: (plan: Plan, index: number, p: LatLon): Plan => ({ ...plan, fence: [...plan.fence.slice(0, index), p, ...plan.fence.slice(index)] }),
  moveCorner: (plan: Plan, index: number, p: LatLon): Plan => ({ ...plan, fence: replaceAt(plan.fence, index, p) }),
  deleteCorner: (plan: Plan, index: number): Plan => ({ ...plan, fence: plan.fence.filter((_, i) => i !== index) }),
};

// ---- upload and comparison with the route on the boat ----

/** Rounded like the backend's route text (6 decimals, about 0.1 m). */
export function round6(p: LatLon): LatLon {
  return [Math.round(p[0] * 1e6) / 1e6, Math.round(p[1] * 1e6) / 1e6];
}

/** The upload body (POST /api/route/upload). Only call when every check passes. */
export function toUpload(plan: Plan): Omit<BoatRoute, "id"> {
  if (!plan.start || !plan.end) throw new Error("start and end are needed");
  return { start: plan.start, wp: plan.wp, end: plan.end, fence: plan.fence };
}

function samePoint(a: LatLon, b: LatLon): boolean {
  // within 2e-6° (about 0.2 m): survives rounding to 6 decimals on either side
  return Math.abs(a[0] - b[0]) <= 2e-6 && Math.abs(a[1] - b[1]) <= 2e-6;
}

function samePoints(a: LatLon[], b: LatLon[]): boolean {
  return a.length === b.length && a.every((p, i) => samePoint(p, b[i]));
}

/** Is this plan the route the backend put on the boat? */
export function matchesBoatRoute(plan: Plan, route: BoatRoute | null): boolean {
  if (!route || !plan.start || !plan.end) return false;
  return samePoint(plan.start, route.start) && samePoint(plan.end, route.end) && samePoints(plan.wp, route.wp) && samePoints(plan.fence, route.fence);
}

/** The route to draw in the Live view: what the backend put on the boat, if the boat still
 *  holds it (`telRoute` undefined = no telemetry yet, so unknown); otherwise the plan, if it
 *  has both ends (with id "" so it is never taken for the boat's). */
export function routeOnBoat(boatRoute: BoatRoute | null, telRoute: string | null | undefined, plan: Plan): BoatRoute | null {
  if (boatRoute && (telRoute === undefined || telRoute === boatRoute.id)) return boatRoute;
  if (plan.start && plan.end) return { id: "", start: plan.start, wp: plan.wp, end: plan.end, fence: plan.fence };
  return null;
}
