// Stored runs as the backend serves them (backend/app/runs_store.py, run_data.py).
// Everything in a run is the boat's own record; the backend only sorts it for display.

import type { BoatRunInfo, LatLon } from "./protocol";

/** The numbers the backend reads from a run file (display only). */
export interface RunStats {
  start_ms: number | null;
  end_ms: number | null;
  duration_s: number | null;
  distance_m: number; // along the recorded track
  samples: number;
  by_says: Record<string, number>; // the boat's answers, counted
  battery: [number, number] | null; // first, last
  end_why: string | null; // the stop event in the close record
}

/** meta.json of a stored run. */
export interface RunMeta extends RunStats {
  id: string;
  source: "boat" | "sd";
  file?: string; // SD import: the file's name
  complete: boolean;
  saved_ms: number;
  chunks: [number, number | null] | null; // download: [got, total]
  len: number | null;
  crc: string | null;
  crc_ok: boolean | null; // download: true once length and CRC matched
  boat: BoatRunInfo | null; // the boat's listing when it was downloaded
  lines: number;
  bad_lines: number;
  closed: boolean;
  route: string | null;
}

/** A test result from a run file: the boat's "sample" record (PROTOCOL.md section 9). */
export interface RunSample {
  n: number | null;
  ms: number | null;
  lat: number | null;
  lon: number | null;
  fix: boolean | null;
  says: string; // the boat's answer: cyano | algae | clear | uncertain
  text: string | null;
  reason: string | null;
  cyano: number | null; // signal, percent
  cyano_min: number | null; // the boat's threshold
  algae: number | null;
  back: number | null;
  runs: number | null;
  runs_cyano: number | null;
  dur: number | null;
}

export interface RunRoute {
  id: string | null;
  start: LatLon | null;
  wp: LatLon[];
  end: LatLon | null;
  fence: LatLon[];
}

export interface RunReview {
  meta: RunMeta;
  route: RunRoute | null;
  track: LatLon[];
  samples: RunSample[];
  events: { ms: number | null; what: string | null; text: string }[];
  stats: RunStats;
  lines: number;
  bad_lines: number;
  closed: boolean;
}

export type DownloadResult = Partial<RunMeta> & { id: string; state: "complete" | "incomplete" | "refused" | "failed"; why: string | null };

export type ExportKind = "geojson" | "gpx" | "telemetry" | "samples";
