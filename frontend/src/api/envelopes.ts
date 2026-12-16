// Browser <-> backend messages ("envelopes"); they carry the boat protocol.
// The full list is at the top of backend/app/hub.py.

import type { BoatMessage, BoatRunInfo, Hello, LatLon, Telemetry } from "./protocol";

export type EstopState = "idle" | "sending" | "unreachable" | "confirmed";

export interface EstopInfo {
  state: EstopState;
  id: number | null;
  attempts: number;
  since_ms: number | null;
}

export interface UploadInfo {
  route: string;
  state: "sending" | "ok" | "refused" | "failed";
  done: number;
  total: number;
  why: string | null;
}

/** A run download from the boat (progress; the REST call returns the result). */
export interface DownloadInfo {
  run: string;
  state: "sending" | "complete" | "incomplete" | "refused" | "failed";
  got: number; // chunks received
  total: number | null;
  why: string | null;
}

/** The route this backend last put on the boat (the boat's telemetry says which id it holds). */
export interface BoatRoute {
  id: string;
  start: LatLon;
  wp: LatLon[];
  end: LatLon;
  fence: LatLon[];
}

/** The backend's session with the boat: hello, auth with the built-in key, time (PROTOCOL.md 4). */
export interface SessionInfo {
  state: "none" | "starting" | "ready" | "failed";
  why: string | null;
}

export interface SimInfo {
  in_range: boolean;
  time_factor?: number;
  gps?: boolean; // the simulated GPS has a fix
  sd?: boolean; // the simulated SD card works
}

export interface Status {
  app: string;
  demo?: boolean; // the online demo (app --demo): simulated boat on a shared server
  proto: number;
  link: { kind: string; description: string; connected: boolean; since_ms?: number | null; sim?: SimInfo };
  data_dir: string | null;
  log_file: string | null;
  log_error: string | null;
  label?: string;
  boat: { hello: Hello | null; tel: Telemetry | null; tel_pc_ms: number | null; cfg?: BoatMessage | null; m_test?: string };
  estop: EstopInfo;
  upload: UploadInfo | null;
  boat_route: BoatRoute | null;
  sensor?: BoatMessage[]; // the latest sensor messages, to replay in order
  boat_runs?: BoatRunInfo[] | null; // the boat's last list of runs
  download?: DownloadInfo | null;
  session?: SessionInfo;
}

export type Envelope =
  | ({ kind: "status" } & Status)
  | { kind: "rx"; pc_ms: number; line: string; msg: BoatMessage }
  | { kind: "bad_rx"; pc_ms: number; line: string; problem: string }
  | { kind: "tx"; pc_ms: number; line: string; msg: BoatMessage }
  | { kind: "link"; pc_ms: number; connected: boolean; text: string }
  | { kind: "link_error"; pc_ms: number; text: string }
  | ({ kind: "estop"; pc_ms: number } & EstopInfo)
  | ({ kind: "upload"; pc_ms: number } & UploadInfo)
  | { kind: "boat_route"; pc_ms: number; route: BoatRoute }
  | ({ kind: "download"; pc_ms: number } & DownloadInfo)
  | ({ kind: "session"; pc_ms: number } & SessionInfo)
  | { kind: "boat_runs"; pc_ms: number; runs: BoatRunInfo[] }
  | { kind: "note"; pc_ms: number; text: string }
  | { kind: "label"; pc_ms: number; text: string }
  | { kind: "cmd_sent"; ref: string | null; id: number; t: string }
  | { kind: "cmd_failed"; ref: string | null; t: string; why: string }
  | { kind: "error"; why: string };
