// Route files: GeoJSON (save / load / export, PLAN.md 5) and GPX (export only).
// GeoJSON is [lon, lat]; the rest of the app uses [lat, lon].

import type { LatLon } from "../api/protocol";
import { DEFAULT_MARGIN, type Plan } from "./model";

type Position = [lon: number, lat: number];

const pos = (p: LatLon): Position => [p[1], p[0]];
const latlon = (q: Position): LatLon => [q[1], q[0]];

function feature(role: string, geometry: object) {
  return { type: "Feature", properties: { role }, geometry };
}

function polygon(points: LatLon[]) {
  return { type: "Polygon", coordinates: [[...points.map(pos), pos(points[0])]] }; // rings are closed
}

function openRing(coords: unknown): LatLon[] | null {
  if (!Array.isArray(coords) || !Array.isArray(coords[0]) || !coords[0].every(isPosition)) return null;
  const ring = (coords[0] as Position[]).map(latlon);
  const closed = ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1];
  return closed ? ring.slice(0, -1) : ring;
}

export function toGeoJSON(plan: Plan, draft: boolean, created = new Date()): object {
  const features = [];
  if (plan.start) features.push(feature("start", { type: "Point", coordinates: pos(plan.start) }));
  if (plan.wp.length) features.push(feature("waypoints", { type: "LineString", coordinates: plan.wp.map(pos) }));
  if (plan.end) features.push(feature("end", { type: "Point", coordinates: pos(plan.end) }));
  if (plan.fence.length) features.push(feature("geofence", polygon(plan.fence)));
  if (plan.area.length) features.push(feature("area", polygon(plan.area)));
  return {
    type: "FeatureCollection",
    properties: { name: plan.name, created: created.toISOString(), margin_m: plan.margin, draft },
    features,
  };
}

function isPosition(v: unknown): v is Position {
  return Array.isArray(v) && v.length >= 2 && typeof v[0] === "number" && typeof v[1] === "number" &&
    Number.isFinite(v[0]) && Number.isFinite(v[1]) && Math.abs(v[0]) <= 180 && Math.abs(v[1]) <= 90;
}

/** Read a route file. Throws a plain-words Error when it cannot be used. */
export function fromGeoJSON(data: unknown, fallbackName = "Route"): Plan {
  const fc = data as { type?: unknown; properties?: Record<string, unknown>; features?: unknown };
  if (!fc || fc.type !== "FeatureCollection" || !Array.isArray(fc.features)) throw new Error("not a GeoJSON route file");
  const props = fc.properties ?? {};
  const plan: Plan = {
    name: typeof props.name === "string" && props.name.trim() ? props.name : fallbackName,
    start: null,
    end: null,
    wp: [],
    fence: [],
    margin: typeof props.margin_m === "number" && props.margin_m > 0 ? props.margin_m : DEFAULT_MARGIN,
    area: [],
  };
  for (const f of fc.features as { properties?: { role?: unknown }; geometry?: { type?: unknown; coordinates?: unknown } }[]) {
    const role = f?.properties?.role;
    const coords = f?.geometry?.coordinates;
    if (role === "start" && isPosition(coords)) plan.start = latlon(coords);
    else if (role === "end" && isPosition(coords)) plan.end = latlon(coords);
    else if (role === "waypoints" && Array.isArray(coords) && coords.every(isPosition)) plan.wp = coords.map(latlon);
    else if (role === "geofence") plan.fence = openRing(coords) ?? plan.fence;
    else if (role === "area") plan.area = openRing(coords) ?? plan.area;
  }
  return plan;
}

function xmlEscape(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** GPX 1.1 with start, waypoints and end as one route (the geofence has no GPX form). */
export function toGPX(plan: Plan): string {
  const points: [LatLon, string][] = [];
  if (plan.start) points.push([plan.start, "Start"]);
  plan.wp.forEach((p, i) => points.push([p, `WP${i + 1}`]));
  if (plan.end) points.push([plan.end, "End"]);
  const rtepts = points.map(([p, name]) => `    <rtept lat="${p[0].toFixed(7)}" lon="${p[1].toFixed(7)}"><name>${name}</name></rtept>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Boat companion app" xmlns="http://www.topografix.com/GPX/1/1">
  <rte>
    <name>${xmlEscape(plan.name)}</name>
${rtepts}
  </rte>
</gpx>
`;
}

/** Offer text as a file download (browser "save as"); no server involved. */
export function download(fileName: string, text: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
