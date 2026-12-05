// The route being planned (PLAN.md 4.2): start + waypoints + end + geofence.
// Plans are plain data: every edit returns a new plan.

import type { BoatRoute } from "../api/envelopes";
import type { LatLon } from "../api/protocol";
import { distance } from "./geo";

export const DEFAULT_MARGIN = 20; // m, for the auto-generated geofence

export interface Plan {
  name: string;
  start: LatLon | null;
  end: LatLon | null;
  wp: LatLon[];
  fence: LatLon[];
  margin: number;
  area: LatLon[]; // survey area for "Cover area"; a planning aid, never uploaded
}

export function emptyPlan(name = "Route 1"): Plan {
  return { name, start: null, end: null, wp: [], fence: [], margin: DEFAULT_MARGIN, area: [] };
}

/** Start, waypoints, end (missing ends left out). */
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

function insertAt<T>(list: T[], index: number, value: T): T[] {
  return [...list.slice(0, index), value, ...list.slice(index)];
}

export const edit = {
  setStart: (plan: Plan, p: LatLon | null): Plan => ({ ...plan, start: p }),
  setEnd: (plan: Plan, p: LatLon | null): Plan => ({ ...plan, end: p }),
  addWaypoint: (plan: Plan, p: LatLon): Plan => ({ ...plan, wp: [...plan.wp, p] }),
  insertWaypoint: (plan: Plan, index: number, p: LatLon): Plan => ({ ...plan, wp: insertAt(plan.wp, index, p) }),
  moveWaypoint: (plan: Plan, index: number, p: LatLon): Plan => ({ ...plan, wp: replaceAt(plan.wp, index, p) }),
  deleteWaypoint: (plan: Plan, index: number): Plan => ({ ...plan, wp: plan.wp.filter((_, i) => i !== index) }),
  swapWaypoints: (plan: Plan, a: number, b: number): Plan => {
    if (a < 0 || b < 0 || a >= plan.wp.length || b >= plan.wp.length) return plan;
    const wp = [...plan.wp];
    [wp[a], wp[b]] = [wp[b], wp[a]];
    return { ...plan, wp };
  },
  addCorner: (plan: Plan, p: LatLon): Plan => ({ ...plan, fence: [...plan.fence, p] }),
  insertCorner: (plan: Plan, index: number, p: LatLon): Plan => ({ ...plan, fence: insertAt(plan.fence, index, p) }),
  addAreaCorner: (plan: Plan, p: LatLon): Plan => ({ ...plan, area: [...plan.area, p] }),
  insertAreaCorner: (plan: Plan, index: number, p: LatLon): Plan => ({ ...plan, area: insertAt(plan.area, index, p) }),
};

// ---- one point of the plan, by reference (selection, context menu, Delete key) ----

export type PointRef =
  | { kind: "start" }
  | { kind: "end" }
  | { kind: "wp"; i: number }
  | { kind: "corner"; i: number } // geofence
  | { kind: "area"; i: number };

export function pointAt(plan: Plan, ref: PointRef): LatLon | null {
  switch (ref.kind) {
    case "start": return plan.start;
    case "end": return plan.end;
    case "wp": return plan.wp[ref.i] ?? null;
    case "corner": return plan.fence[ref.i] ?? null;
    case "area": return plan.area[ref.i] ?? null;
  }
}

export function movePoint(plan: Plan, ref: PointRef, p: LatLon): Plan {
  switch (ref.kind) {
    case "start": return { ...plan, start: p };
    case "end": return { ...plan, end: p };
    case "wp": return { ...plan, wp: replaceAt(plan.wp, ref.i, p) };
    case "corner": return { ...plan, fence: replaceAt(plan.fence, ref.i, p) };
    case "area": return { ...plan, area: replaceAt(plan.area, ref.i, p) };
  }
}

export function deletePoint(plan: Plan, ref: PointRef): Plan {
  switch (ref.kind) {
    case "start": return { ...plan, start: null };
    case "end": return { ...plan, end: null };
    case "wp": return { ...plan, wp: plan.wp.filter((_, i) => i !== ref.i) };
    case "corner": return { ...plan, fence: plan.fence.filter((_, i) => i !== ref.i) };
    case "area": return { ...plan, area: plan.area.filter((_, i) => i !== ref.i) };
  }
}

export function pointName(ref: PointRef): string {
  switch (ref.kind) {
    case "start": return "Start";
    case "end": return "End";
    case "wp": return `Waypoint ${ref.i + 1}`;
    case "corner": return `Geofence corner ${ref.i + 1}`;
    case "area": return `Area corner ${ref.i + 1}`;
  }
}

export function sameRef(a: PointRef | null, b: PointRef | null): boolean {
  if (!a || !b || a.kind !== b.kind) return false;
  return !("i" in a) || a.i === (b as { i: number }).i;
}

/** The PointRef of each entry of sequence(plan). */
export function sequenceRefs(plan: Plan): PointRef[] {
  return [
    ...(plan.start ? [{ kind: "start" } as const] : []),
    ...plan.wp.map((_, i) => ({ kind: "wp", i }) as const),
    ...(plan.end ? [{ kind: "end" } as const] : []),
  ];
}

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
  return Math.abs(a[0] - b[0]) <= 2e-6 && Math.abs(a[1] - b[1]) <= 2e-6; // ~0.2 m, survives rounding
}

function samePoints(a: LatLon[], b: LatLon[]): boolean {
  return a.length === b.length && a.every((p, i) => samePoint(p, b[i]));
}

/** Is this plan the route the backend put on the boat? */
export function matchesBoatRoute(plan: Plan, route: BoatRoute | null): boolean {
  if (!route || !plan.start || !plan.end) return false;
  return samePoint(plan.start, route.start) && samePoint(plan.end, route.end) && samePoints(plan.wp, route.wp) && samePoints(plan.fence, route.fence);
}

/** Route for the Live view: the boat's (if it still holds it), else the plan with id "".
 *  telRoute undefined = no telemetry yet. */
export function routeOnBoat(boatRoute: BoatRoute | null, telRoute: string | null | undefined, plan: Plan): BoatRoute | null {
  if (boatRoute && (telRoute === undefined || telRoute === boatRoute.id)) return boatRoute;
  if (plan.start && plan.end) return { id: "", start: plan.start, wp: plan.wp, end: plan.end, fence: plan.fence };
  return null;
}
