// Names from the app <-> boat protocol that the frontend needs.
//
// TEMPORARY PROTOCOL, FOR TESTING WITH THE SIMULATOR ONLY (docs/PROTOCOL.md, proto "temp-1").
// Mirrors backend/protocol.py. Replaced at milestone M9; every protocol name the frontend
// uses lives in this file so that change touches one place.

export type LatLon = [lat: number, lon: number];

// ---- commands the browser may ask the backend to send ----
export const CMD_ARM = "arm";
export const CMD_START = "start";
export const CMD_DISARM = "disarm";
export const CMD_ESTOP = "estop";
export type Command = typeof CMD_ARM | typeof CMD_START | typeof CMD_DISARM | typeof CMD_ESTOP | "ping" | "hello";

// ---- boat -> app ----
export const MSG_HELLO = "hello";
export const MSG_TEL = "tel";
export const MSG_ACK = "ack";
export const MSG_EVENT = "event";

export const ARM_ARMED = "armed";
export const ARM_DISARMED = "disarmed";

export const MODE_IDLE = "idle"; // disarmed: boot, after disarm, after the mission
export const MODE_READY = "ready"; // armed, waiting for start
export const MODE_MISSION = "mission"; // driving the route
export const MODE_STOPPED = "stopped"; // disarmed after E-stop or the boat's own stop

export const EV_STARTED = "started";
export const EV_MISSION_DONE = "mission_done";
export const EV_FENCE = "fence";
export const EV_ESTOP = "estop";

/** Any message from the boat: an object with a string type "t". */
export interface BoatMessage {
  t: string;
  [field: string]: unknown;
}

export interface Telemetry extends BoatMessage {
  t: "tel";
  ms: number;
  arm: string;
  mode: string;
  lat: number;
  lon: number;
  fix: boolean;
  hdg: number; // degrees, 0 = north
  spd: number; // m/s
  bat: number; // percent
  route: string | null; // id of the stored route
  wp: number; // next target: index into waypoints + [end]; -1 when not on a mission
}

export interface Hello extends BoatMessage {
  t: "hello";
  proto?: string;
  fw?: string;
  board?: string;
  boat?: string;
}

export interface Ack extends BoatMessage {
  t: "ack";
  id: number | null;
  cmd?: string;
  ok: boolean;
  why?: string;
}

// ---- route limits ----
export const MAX_WAYPOINTS = 50;
export const MAX_FENCE_CORNERS = 30;

/** Plain words for the "why" of a refusal (shown inline, never in a dialog). */
const WHY_TEXT: Record<string, string> = {
  unknown: "unknown command",
  bad: "bad command or route",
  armed: "the boat is armed",
  not_armed: "the boat is not armed",
  no_route: "no route on the boat",
  on_mission: "the boat is on a mission",
  incomplete: "route arrived incomplete",
  checksum: "route checksum did not match",
  busy: "the boat is busy",
};

export function whyText(why: string | undefined | null): string {
  if (!why) return "refused";
  return WHY_TEXT[why] ?? why;
}

export function isTelemetry(msg: BoatMessage): msg is Telemetry {
  return msg.t === MSG_TEL && typeof msg.lat === "number" && typeof msg.lon === "number" && typeof msg.arm === "string";
}

export function isAck(msg: BoatMessage): msg is Ack {
  return msg.t === MSG_ACK && typeof msg.ok === "boolean";
}
