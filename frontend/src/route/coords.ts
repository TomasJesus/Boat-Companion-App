// Coordinates typed or pasted by the user: "54.911, 9.785", "54.911 9.785",
// "N54.911 E9.785", "54°54'39.6"N 9°47'06"E". Latitude first, like Google Maps.

import type { LatLon } from "../api/protocol";

// One coordinate: optional hemisphere, degrees, optional minutes / seconds, optional hemisphere.
const PART = String.raw`([NSEW])?\s*(-?\d+(?:\.\d+)?)\s*°?\s*(?:(\d+(?:\.\d+)?)\s*['′]\s*)?(?:(\d+(?:\.\d+)?)\s*(?:["″]|'')\s*)?([NSEW])?`;
const PAIR = new RegExp(String.raw`^\s*${PART}\s*[,;\s]\s*${PART}\s*$`, "i");

function value(hemiBefore: string | undefined, deg: string, min: string | undefined, sec: string | undefined, hemiAfter: string | undefined): [number, string | null] | null {
  const hemi = (hemiBefore ?? hemiAfter ?? "").toUpperCase() || null;
  if (hemiBefore && hemiAfter) return null;
  let v = Math.abs(Number(deg)) + (min ? Number(min) / 60 : 0) + (sec ? Number(sec) / 3600 : 0);
  if ((min && Number(min) >= 60) || (sec && Number(sec) >= 60)) return null;
  if (deg.startsWith("-") || hemi === "S" || hemi === "W") v = -v;
  if (deg.startsWith("-") && hemi) return null; // "-54 N" is ambiguous
  return [v, hemi];
}

/** Parse "lat, lon" in the formats above; null when it is not a coordinate pair. */
export function parseCoords(text: string): LatLon | null {
  const m = PAIR.exec(text);
  if (!m) return null;
  const a = value(m[1], m[2], m[3], m[4], m[5]);
  const b = value(m[6], m[7], m[8], m[9], m[10]);
  if (!a || !b) return null;
  let [lat, lon] = [a[0], b[0]];
  // Hemisphere letters may put longitude first: "E9.785 N54.911".
  if ((a[1] === "E" || a[1] === "W") && (b[1] === "N" || b[1] === "S")) [lat, lon] = [b[0], a[0]];
  else if ((a[1] === "E" || a[1] === "W") || (b[1] === "N" || b[1] === "S")) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return [lat, lon];
}
