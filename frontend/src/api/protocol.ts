// Protocol names the frontend needs. Mirrors backend/protocol.py.
// TEMPORARY protocol "temp-1" (docs/PROTOCOL.md), simulator only, replaced in M9.

export type LatLon = [lat: number, lon: number];

// ---- commands the browser may ask the backend to send ----
export const CMD_ARM = "arm";
export const CMD_START = "start";
export const CMD_DISARM = "disarm";
export const CMD_ESTOP = "estop";
// Sensor commands (PROTOCOL.md section 5)
export const CMD_S_LED = "s_led"; // args: led
export const CMD_S_READ = "s_read";
export const CMD_S_TEST = "s_test";
export const CMD_S_CAL = "s_cal";
export const CMD_S_ABORT = "s_abort";
export const CMD_S_SET = "s_set"; // args: gain, duty_blue, duty_amber
export const CMD_S_GET = "s_get";
export type SensorCommand = typeof CMD_S_LED | typeof CMD_S_READ | typeof CMD_S_TEST | typeof CMD_S_CAL | typeof CMD_S_ABORT | typeof CMD_S_SET | typeof CMD_S_GET;
// Runs (PROTOCOL.md section 6): the boat answers with its "runs" list. Downloads go over REST.
export const CMD_RUNS = "runs";
export type Command = typeof CMD_ARM | typeof CMD_START | typeof CMD_DISARM | typeof CMD_ESTOP | "ping" | "hello" | SensorCommand | typeof CMD_RUNS;

// ---- boat -> app ----
export const MSG_HELLO = "hello";
export const MSG_TEL = "tel";
export const MSG_ACK = "ack";
export const MSG_EVENT = "event";
export const MSG_SENSOR = "sensor";
export const MSG_READING = "reading";
export const MSG_TEST = "test";
export const MSG_DETECT = "detect";
export const MSG_CALPT = "calpt";
export const MSG_CAL = "cal";
export const MSG_RUNS = "runs";

export const ARM_ARMED = "armed";
export const ARM_DISARMED = "disarmed";

export const MODE_IDLE = "idle"; // disarmed: boot, after disarm, after the mission
export const MODE_READY = "ready"; // armed, waiting for start
export const MODE_MISSION = "mission"; // driving the route
export const MODE_STOPPED = "stopped"; // disarmed after E-stop or the boat's own stop

export const EV_ARMED = "armed";
export const EV_DISARMED = "disarmed";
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

// ---- sensor (the bench protocol's shapes, PROTOCOL.md section 5) ----

export const GAINS = ["0.5x", "1x", "2x", "4x", "8x", "16x", "32x", "64x", "128x", "256x", "512x"];
export const CAL_DUTIES = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
/** The 10 AS7341 channels in the order of every channel array. nm: centre wavelength. */
export const CHANNELS: { name: string; nm: number | null }[] = [
  { name: "F1", nm: 415 }, { name: "F2", nm: 445 }, { name: "F3", nm: 480 }, { name: "F4", nm: 515 },
  { name: "F5", nm: 555 }, { name: "F6", nm: 590 }, { name: "F7", nm: 630 }, { name: "F8", nm: 680 },
  { name: "CLEAR", nm: null }, { name: "NIR", nm: 910 },
];

export interface SensorState extends BoatMessage {
  t: "sensor";
  led: string; // off | blue | amber
  duty: { blue: number; amber: number }; // percent
  busy: boolean;
  calibrating: boolean;
  cal: boolean; // a calibration is stored
  cal_match: boolean; // … and it has usable points for the current settings
  gain: string;
  fs: number; // full-scale count
  sensor_ok: boolean;
}

export interface Reading extends BoatMessage {
  t: "reading";
  seq: number;
  ms: number;
  src: string; // single | test
  phase?: string; // dark1 | blue | dark2 | amber
  led: string;
  duty: number;
  gain: string;
  fs: number;
  sat: number[]; // 1 = saturated (the boat decides)
  ch: number[]; // raw counts
}

export interface SensorTest extends BoatMessage {
  t: "test";
  seq: number;
  ms: number;
  kind: string; // sample | cal
  run?: number;
  runs?: number;
  pass?: number;
  step?: number;
  steps?: number;
  pct?: number; // calibration progress
  gain: string;
  duty: { blue: number; amber: number };
  sat: boolean;
}

export interface Detect extends BoatMessage {
  t: "detect";
  ms: number;
  test_seq: number;
  state: string; // clear | algae | cyano | confirm | uncertain
  label: string;
  why?: Record<string, number | boolean | string>;
  votes?: Record<string, number>;
  lat?: number;
  lon?: number;
}

export interface CalPoint extends BoatMessage {
  t: "calpt";
  led: string;
  gain: string;
  duty: number;
  status: string;
  min_pct?: number;
}

export interface CalSummary extends BoatMessage {
  t: "cal";
  src: string; // run | stored
  ok: boolean;
  label: string;
  gains: string[];
  duties: number[];
  usable: { blue: number; amber: number };
  blue: string[]; // one string per gain, one letter per duty: o s a w u -
  amber: string[];
}

const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);
const str = (v: unknown) => typeof v === "string";
const nums = (v: unknown, n: number) => Array.isArray(v) && v.length === n && v.every(num);

/** Checks the fields the app uses, so a malformed sensor message is ignored, never a crash. */
export function sensorMessage(msg: BoatMessage): SensorState | Reading | SensorTest | Detect | CalPoint | CalSummary | null {
  const m = msg as Record<string, unknown>;
  const duty = m.duty as Record<string, unknown> | undefined;
  switch (msg.t) {
    case MSG_SENSOR:
      return str(m.led) && !!duty && num(duty.blue) && num(duty.amber) && str(m.gain) && num(m.fs) ? (msg as SensorState) : null;
    case MSG_READING:
      return num(m.seq) && num(m.fs) && nums(m.ch, 10) && nums(m.sat, 10) && str(m.led) ? (msg as Reading) : null;
    case MSG_TEST:
      return num(m.seq) && str(m.kind) && str(m.gain) && !!duty ? (msg as SensorTest) : null;
    case MSG_DETECT:
      return num(m.test_seq) && str(m.state) && str(m.label) ? (msg as Detect) : null;
    case MSG_CALPT:
      return str(m.led) && str(m.gain) && num(m.duty) && str(m.status) ? (msg as CalPoint) : null;
    case MSG_CAL:
      return str(m.src) && Array.isArray(m.gains) && Array.isArray(m.blue) && Array.isArray(m.amber) ? (msg as CalSummary) : null;
    default:
      return null;
  }
}

// ---- route limits ----
export const MAX_WAYPOINTS = 100;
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
  busy: "the sensor is busy",
  no_sensor: "the sensor is not working",
  no_run: "the boat has no such run",
};

export function whyText(why: string | undefined | null): string {
  if (!why) return "refused";
  return WHY_TEXT[why] ?? why;
}

/** One run on the boat's SD card, from its "runs" list. */
export interface BoatRunInfo {
  id: string;
  ms: number; // start
  end_ms: number | null;
  lines: number;
  len: number; // bytes
  crc: string;
  done: boolean; // false while it is still being recorded
}

/** The runs in a "runs" message; bad entries are left out. */
export function runsList(msg: BoatMessage): BoatRunInfo[] | null {
  if (msg.t !== MSG_RUNS || !Array.isArray(msg.runs)) return null;
  return msg.runs.filter((r): r is BoatRunInfo => {
    const o = r as Partial<BoatRunInfo> | null;
    return !!o && typeof o === "object" && typeof o.id === "string" && typeof o.ms === "number";
  });
}

export function isTelemetry(msg: BoatMessage): msg is Telemetry {
  return msg.t === MSG_TEL && typeof msg.lat === "number" && typeof msg.lon === "number" && typeof msg.arm === "string";
}

export function isAck(msg: BoatMessage): msg is Ack {
  return msg.t === MSG_ACK && typeof msg.ok === "boolean";
}
