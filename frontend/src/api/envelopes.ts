// Messages between the browser and the backend ("envelopes"). They are NOT the boat protocol:
// they carry it. The authoritative list is at the top of backend/app/hub.py.

import type { BoatMessage, Hello, LatLon, Telemetry } from "./protocol";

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

/** The route this backend last put on the boat (the boat's telemetry says which id it holds). */
export interface BoatRoute {
  id: string;
  start: LatLon;
  wp: LatLon[];
  end: LatLon;
  fence: LatLon[];
}

export interface Status {
  app: string;
  proto: string;
  link: { kind: string; description: string; connected: boolean; sim?: { in_range: boolean } };
  data_dir: string | null;
  log_file: string | null;
  log_error: string | null;
  boat: { hello: Hello | null; tel: Telemetry | null; tel_pc_ms: number | null };
  estop: EstopInfo;
  upload: UploadInfo | null;
  boat_route: BoatRoute | null;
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
  | { kind: "cmd_sent"; ref: string | null; id: number; t: string }
  | { kind: "cmd_failed"; ref: string | null; t: string; why: string }
  | { kind: "error"; why: string };
