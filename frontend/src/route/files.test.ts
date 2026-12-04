import { describe, expect, it } from "vitest";
import { goodPlan } from "../test/fixtures";
import { fromGeoJSON, toGeoJSON, toGPX } from "./files";
import { emptyPlan } from "./model";

describe("route files", () => {
  it("round-trips a plan through GeoJSON", () => {
    const plan = goodPlan();
    const data = JSON.parse(JSON.stringify(toGeoJSON(plan, false)));
    expect(fromGeoJSON(data)).toEqual(plan);
  });

  it("writes [lon, lat] and a closed geofence ring", () => {
    const plan = goodPlan();
    const data = toGeoJSON(plan, true) as { properties: { draft: boolean }; features: { properties: { role: string }; geometry: { coordinates: unknown } }[] };
    expect(data.properties.draft).toBe(true);
    const start = data.features.find((f) => f.properties.role === "start")!;
    expect(start.geometry.coordinates).toEqual([plan.start![1], plan.start![0]]);
    const ring = (data.features.find((f) => f.properties.role === "geofence")!.geometry.coordinates as number[][][])[0];
    expect(ring[0]).toEqual(ring[ring.length - 1]);
    expect(ring).toHaveLength(plan.fence.length + 1);
  });

  it("keeps an unfinished plan", () => {
    const plan = { ...emptyPlan("Draft"), start: [54.91, 9.78] as [number, number] };
    expect(fromGeoJSON(toGeoJSON(plan, true))).toEqual(plan);
  });

  it("refuses files that are not route files, in plain words", () => {
    expect(() => fromGeoJSON({ hello: 1 })).toThrow("not a GeoJSON route file");
    expect(() => fromGeoJSON(null)).toThrow();
  });

  it("ignores bad coordinates instead of crashing", () => {
    const plan = fromGeoJSON({ type: "FeatureCollection", features: [{ properties: { role: "start" }, geometry: { coordinates: ["x", 1] } }] }, "F");
    expect(plan.start).toBeNull();
    expect(plan.name).toBe("F");
  });

  it("exports GPX with start, waypoints and end, escaping the name", () => {
    const gpx = toGPX({ ...goodPlan(), name: "A & <B>" });
    expect(gpx).toContain("<name>A &amp; &lt;B&gt;</name>");
    expect(gpx.match(/<rtept /g)).toHaveLength(4);
    expect(gpx).toContain("<name>WP2</name>");
  });
});
