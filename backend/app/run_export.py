"""Exports of a run (CLAUDE.md "Logs and data"): route + track + samples as GeoJSON / GPX,
telemetry and samples as CSV. Made from the run file; the boat's values unchanged."""

import csv
import datetime
import io
import json
from typing import Any
from xml.sax.saxutils import escape

from app.run_data import Run

TEL_COLUMNS = ["ms", "lat", "lon", "fix", "hdg", "spd", "bat", "arm", "mode", "wp"]
EXPORTS = {  # kind -> (file name, media type)
    "geojson": ("{id}.geojson", "application/geo+json"),
    "gpx": ("{id}.gpx", "application/gpx+xml"),
    "telemetry": ("{id}_telemetry.csv", "text/csv"),
    "samples": ("{id}_samples.csv", "text/csv"),
}


def iso(ms: Any) -> str:
    if not isinstance(ms, (int, float)):
        return ""
    return datetime.datetime.fromtimestamp(ms / 1000, datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def _lonlat(pt: list[float]) -> list[float]:
    return [pt[1], pt[0]]  # GeoJSON order


def geojson(run_id: str, run: Run) -> str:
    feats: list[dict[str, Any]] = []
    route = run.route() or {}
    if route.get("start"):
        feats.append({"type": "Feature", "properties": {"role": "start"}, "geometry": {"type": "Point", "coordinates": _lonlat(route["start"])}})
    if route.get("wp"):
        feats.append({"type": "Feature", "properties": {"role": "waypoints"}, "geometry": {"type": "LineString", "coordinates": [_lonlat(x) for x in route["wp"]]}})
    if route.get("end"):
        feats.append({"type": "Feature", "properties": {"role": "end"}, "geometry": {"type": "Point", "coordinates": _lonlat(route["end"])}})
    if len(route.get("fence") or []) >= 3:
        ring = [_lonlat(x) for x in route["fence"]]
        feats.append({"type": "Feature", "properties": {"role": "geofence"}, "geometry": {"type": "Polygon", "coordinates": [ring + [ring[0]]]}})
    track = run.track()
    if len(track) >= 2:
        feats.append({"type": "Feature", "properties": {"role": "track"}, "geometry": {"type": "LineString", "coordinates": [_lonlat(x) for x in track]}})
    for s in run.samples:
        if isinstance(s.get("lat"), (int, float)) and isinstance(s.get("lon"), (int, float)):
            feats.append({"type": "Feature", "geometry": {"type": "Point", "coordinates": [s["lon"], s["lat"]]},
                          "properties": {"role": "sample", "test_seq": s.get("test_seq"), "time": iso(s.get("ms")),
                                         "boat_says": s["state"], "label": s.get("label", ""), **(s.get("why") or {})}})
    return json.dumps({"type": "FeatureCollection", "properties": {"run": run_id, **run.stats()}, "features": feats}, ensure_ascii=False, indent=1)


def gpx(run_id: str, run: Run) -> str:
    route = run.route() or {}
    out = ['<?xml version="1.0" encoding="UTF-8"?>',
           '<gpx version="1.1" creator="Boat companion app" xmlns="http://www.topografix.com/GPX/1/1">']
    for s in run.samples:
        if isinstance(s.get("lat"), (int, float)) and isinstance(s.get("lon"), (int, float)):
            out.append(f'  <wpt lat="{s["lat"]}" lon="{s["lon"]}"><time>{iso(s.get("ms"))}</time>'
                       f'<name>#{s.get("test_seq")} {escape(s["state"])}</name><desc>{escape(str(s.get("label", "")))}</desc></wpt>')
    points = [route.get("start"), *(route.get("wp") or []), route.get("end")]
    out.append(f"  <rte><name>{escape(run_id)} route</name>")
    out += [f'    <rtept lat="{q[0]}" lon="{q[1]}"/>' for q in points if q]
    out.append("  </rte>")
    out.append(f"  <trk><name>{escape(run_id)} track</name><trkseg>")
    out += [f'    <trkpt lat="{t["lat"]}" lon="{t["lon"]}"><time>{iso(t.get("ms"))}</time></trkpt>' for t in run.tel]
    out.append("  </trkseg></trk>")
    out.append("</gpx>")
    return "\n".join(out) + "\n"


def telemetry_csv(run: Run) -> str:
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator="\n")
    w.writerow(["time_utc", *TEL_COLUMNS])
    for t in run.tel:
        w.writerow([iso(t.get("ms")), *(t.get(c, "") for c in TEL_COLUMNS)])
    return buf.getvalue()


def samples_csv(run: Run) -> str:
    """One row per final answer; every "why" field the boat sent gets a column (as text)."""
    why_keys: list[str] = []
    for s in run.samples:
        for k in (s.get("why") or {}):
            if k not in why_keys:
                why_keys.append(k)
    vote_keys = ["clear", "algae", "cyano", "near", "invalid"]
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator="\n")
    w.writerow(["time_utc", "ms", "test_seq", "lat", "lon", "boat_says", "label", *why_keys, *(f"votes_{k}" for k in vote_keys)])
    for s in run.samples:
        why, votes = s.get("why") or {}, s.get("votes") or {}
        w.writerow([iso(s.get("ms")), s.get("ms", ""), s.get("test_seq", ""), s.get("lat", ""), s.get("lon", ""),
                    s["state"], s.get("label", ""), *(why.get(k, "") for k in why_keys), *(votes.get(k, "") for k in vote_keys)])
    return buf.getvalue()


def export(kind: str, run_id: str, run: Run) -> str:
    if kind == "geojson":
        return geojson(run_id, run)
    if kind == "gpx":
        return gpx(run_id, run)
    if kind == "telemetry":
        return telemetry_csv(run)
    if kind == "samples":
        return samples_csv(run)
    raise ValueError(kind)
