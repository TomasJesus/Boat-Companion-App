// Protocol names the frontend needs: protocol v1 (docs/PROTOCOL.md). Mirrors backend/protocol.py.

export type LatLon = [lat: number, lon: number];

export const PROTO = 1;

// ---- commands the browser may ask the backend to send (hello / auth / time: the backend) ----
export const CMD_ARM = "arm"; // args: no_fix_ok (indoor test, PROTOCOL.md 5.3)
export const CMD_START = "start";
export const CMD_DISARM = "disarm";
export const CMD_ESTOP = "estop";
// Sensor commands (PROTOCOL.md section 5.1)
export const CMD_S_LED = "s_led"; // args: led, pct
export const CMD_S_READ = "s_read";
export const CMD_S_TEST = "s_test";
export const CMD_S_CAL = "s_cal";
export const CMD_S_STOP = "s_stop";
export const CMD_S_SET = "s_set"; // args: gain (index), pct (test LED power)
export const CMD_S_GET = "s_get";
export type SensorCommand = typeof CMD_S_LED | typeof CMD_S_READ | typeof CMD_S_TEST | typeof CMD_S_CAL | typeof CMD_S_STOP | typeof CMD_S_SET | typeof CMD_S_GET;
// Runs (PROTOCOL.md section 10.4): the backend joins the boat's list. Downloads go over REST.
export const CMD_RUNS = "runs";
// Boat settings (PROTOCOL.md 5.4): args name: whole number, for names in the boat's b_cfg.
export const CMD_B_SET = "b_set";
// Motor test (PROTOCOL.md 5.5): args motor, one motor at a time while disarmed.
export const CMD_M_TEST = "m_test";
export type Command = typeof CMD_ARM | typeof CMD_START | typeof CMD_DISARM | typeof CMD_ESTOP | "ping" | SensorCommand | typeof CMD_RUNS | typeof CMD_B_SET | typeof CMD_M_TEST;

// ---- boat -> app ----
export const MSG_HELLO = "hello";
export const MSG_TEL = "tel";
export const MSG_ACK = "ack";
export const MSG_EVENT = "event";
export const MSG_SENSOR = "sensor";
export const MSG_READING = "reading";
export const MSG_SRUN = "srun";
export const MSG_SAMPLE = "sample";
export const MSG_CALPT = "calpt";
export const MSG_CAL = "cal";
export const MSG_B_CFG = "b_cfg";

export const ARM_ARMED = "armed";
export const ARM_DISARMED = "disarmed";

export const MODE_IDLE = "idle"; // disarmed: start-up, after disarm, after the end point
export const MODE_READY = "ready"; // armed, waiting for start
export const MODE_MISSION = "mission"; // following the route
export const MODE_STOPPED = "stopped"; // disarmed after E-stop, the geofence or the boat's own stop

export const EV_ARMED = "armed";
export const EV_DISARMED = "disarmed";
export const EV_STARTED = "started";
export const EV_MISSION_DONE = "mission_done";
export const EV_FENCE = "fence";
export const EV_ESTOP = "estop";
export const EV_STOPPED = "stopped"; // the boat code stopped (text: why)
export const EV_SD_ERROR = "sd_error";
export const EV_NOTE = "note";
export const EV_M_TEST = "m_test"; // the motor test changed (text: left / right / off)

export type Motor = "off" | "left" | "right";
export function isMotor(x: unknown): x is Motor {
  return x === "off" || x === "left" || x === "right";
}

/** Any message from the boat: an object with a string type "t". */
export interface BoatMessage {
  t: string;
  [field: string]: unknown;
}

export interface Telemetry extends BoatMessage {
  t: "tel";
  ms: number;
  clock?: string; // gps | app | boot
  arm: string;
  mode: string;
  lat: number | null; // null before the boat's first position
  lon: number | null;
  fix: boolean;
  hdg: number | null; // degrees, 0 = north; null when unknown
  spd: number | null; // m/s
  bat: number | null; // percent
  route: string | null; // id of the stored route
  wp: number; // next target: index into waypoints + [end]; -1 when not on a mission
  smp?: number; // samples since the last start
  sd?: boolean; // the SD card works
}

/** The boat's position from telemetry, or null before it has one. */
export function telPos(tel: Telemetry | null | undefined): LatLon | null {
  return tel && typeof tel.lat === "number" && typeof tel.lon === "number" ? [tel.lat, tel.lon] : null;
}

export interface Hello extends BoatMessage {
  t: "hello";
  proto?: number;
  fw?: string;
  board?: string;
  boat?: string;
  boot?: number; // a new value means the boat restarted
  up?: number; // seconds since start-up
  key?: boolean;
}

/** The boat code's settings the app may change (PROTOCOL.md 5.4): name -> whole number. */
export interface BoatCfg extends BoatMessage {
  t: "b_cfg";
  set: Record<string, number>;
  min: Record<string, number>;
  max: Record<string, number>;
}

export function isBoatCfg(msg: BoatMessage | null | undefined): msg is BoatCfg {
  const obj = (v: unknown) => !!v && typeof v === "object" && !Array.isArray(v);
  return !!msg && msg.t === MSG_B_CFG && obj(msg.set) && obj(msg.min) && obj(msg.max);
}

export interface Ack extends BoatMessage {
  t: "ack";
  id: number | null;
  cmd?: string;
  ok: boolean;
  why?: string;
}

// ---- bacteria sensor (PROTOCOL.md section 9: the BacteriaSensor library's structs) ----

/** Gain names by index (the protocol sends the index 0 … 10). */
export const GAINS = ["0.5x", "1x", "2x", "4x", "8x", "16x", "32x", "64x", "128x", "256x", "512x"];
export const gainName = (i: number | null | undefined) => (typeof i === "number" ? GAINS[i] ?? `#${i}` : "--");
/** LED power steps of the calibration grid, percent. */
export const POWERS = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
/** The 10 AS7341 channels in the order of every channel array. nm: centre wavelength. */
export const CHANNELS: { name: string; nm: number | null }[] = [
  { name: "F1", nm: 415 }, { name: "F2", nm: 445 }, { name: "F3", nm: 480 }, { name: "F4", nm: 515 },
  { name: "F5", nm: 555 }, { name: "F6", nm: 590 }, { name: "F7", nm: 630 }, { name: "F8", nm: 680 },
  { name: "Clear", nm: null }, { name: "NIR", nm: 910 },
];

export interface SensorState extends BoatMessage {
  t: "sensor";
  found: boolean; // the AS7341 answers
  busy: boolean;
  testing: boolean;
  calibrating: boolean;
  cal_pct: number; // calibration progress
  cal_stored: boolean;
  cal_ok: boolean; // the calibration covers the current gain and test power
  led: string; // off | blue | amber
  led_pct: number;
  gain: number; // index into GAINS
  pct: number; // LED power of a test's first run
  fs: number; // full-scale count
}

export interface Reading extends BoatMessage {
  t: "reading";
  ms: number;
  src: string; // single | test | calibration
  phase: string; // dark1 | blue | dark2 | amber, "" for a single reading
  led: string;
  led_pct: number;
  gain: number;
  fs: number;
  sat: number[]; // 1 = saturated (the boat decides)
  ch: number[]; // raw counts
}

/** One run of a test (bacteria_run_t). */
export interface SensorRun extends BoatMessage {
  t: "srun";
  ms: number;
  run: number;
  runs: number; // 1, or 9 once the confirmation started
  pass: number;
  gain: number;
  pb: number; // blue LED power
  pa: number; // amber LED power
  sat: boolean;
  says: string; // cyano | clear | uncertain | none
  reason: string;
  cal: boolean;
  cyano: number;
  cyano_min: number;
}

/** The final answer of a test (bacteria_result_t + position). */
export interface Sample extends BoatMessage {
  t: "sample";
  ms: number;
  n: number; // sample number since the boat started
  lat: number | null;
  lon: number | null;
  fix?: boolean;
  says: string; // cyano | algae | clear | uncertain
  text: string;
  reason: string;
  cyano?: number;
  cyano_min?: number;
  algae?: number;
  back?: number;
  runs?: number;
  runs_cyano?: number;
  dur?: number; // ms
}

export interface CalPoint extends BoatMessage {
  t: "calpt";
  led: string;
  gain: number;
  pct: number;
  status: string;
  min?: number; // detection threshold here
}

export interface CalSummary extends BoatMessage {
  t: "cal";
  stored: boolean;
  ok?: boolean; // only right after a calibration: passed and saved
  usable_b: number; // of 110
  usable_a: number;
  blue: string[]; // one string per gain, one letter per power: o s a w u -
  amber: string[];
}

const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);
const str = (v: unknown) => typeof v === "string";
const nums = (v: unknown, n: number) => Array.isArray(v) && v.length === n && v.every(num);
const strs = (v: unknown) => Array.isArray(v) && v.every(str);

/** Checks the fields the app uses, so a malformed sensor message is ignored, never a crash. */
export function sensorMessage(msg: BoatMessage): SensorState | Reading | SensorRun | Sample | CalPoint | CalSummary | null {
  const m = msg as Record<string, unknown>;
  switch (msg.t) {
    case MSG_SENSOR:
      return str(m.led) && num(m.gain) && num(m.pct) && num(m.fs) && typeof m.busy === "boolean" ? (msg as SensorState) : null;
    case MSG_READING:
      return num(m.fs) && nums(m.ch, 10) && nums(m.sat, 10) && str(m.led) && num(m.gain) ? (msg as Reading) : null;
    case MSG_SRUN:
      return num(m.run) && num(m.runs) && str(m.says) && num(m.gain) ? (msg as SensorRun) : null;
    case MSG_SAMPLE:
      return num(m.n) && num(m.ms) && str(m.says) && str(m.text) ? (msg as Sample) : null;
    case MSG_CALPT:
      return str(m.led) && num(m.gain) && num(m.pct) && str(m.status) ? (msg as CalPoint) : null;
    case MSG_CAL:
      return typeof m.stored === "boolean" && strs(m.blue) && strs(m.amber) ? (msg as CalSummary) : null;
    default:
      return null;
  }
}

/** Plain words for the "why" of a refusal (shown inline, never in a dialog). */
const WHY_TEXT: Record<string, string> = {
  unknown: "unknown command",
  bad: "bad command or route",
  locked: "not signed in to the boat yet",
  bad_key: "the boat refused the app's key",
  armed: "the boat is armed",
  not_armed: "the boat is not armed",
  no_route: "no route on the boat",
  no_sd: "the boat's SD card is missing or not working",
  no_fix: "no GPS fix",
  outside_fence: "the boat is outside the geofence",
  too_big: "the route is too big for the boat's memory",
  incomplete: "route arrived incomplete",
  checksum: "route checksum did not match",
  no_run: "the boat has no such run",
  recording: "the boat is still recording that run",
  busy: "the sensor is busy",
  no_sensor: "the sensor is not working",
};

export function whyText(why: string | undefined | null): string {
  if (!why) return "refused";
  return WHY_TEXT[why] ?? why;
}

/** One run on the boat's SD card, from its list of runs. */
export interface BoatRunInfo {
  id: string;
  ms: number; // start
  end_ms: number | null;
  lines: number;
  len: number; // bytes
  crc: string;
  done: boolean; // false: still being recorded, or left unfinished (power cut, card error)
}

/** The usable entries of the boat's run list. */
export function runsList(runs: unknown): BoatRunInfo[] {
  if (!Array.isArray(runs)) return [];
  return runs.filter((r): r is BoatRunInfo => {
    const o = r as Partial<BoatRunInfo> | null;
    return !!o && typeof o === "object" && typeof o.id === "string" && typeof o.ms === "number";
  });
}

export function isTelemetry(msg: BoatMessage): msg is Telemetry {
  const posOk = (v: unknown) => v === null || typeof v === "number";
  return msg.t === MSG_TEL && typeof msg.arm === "string" && typeof msg.mode === "string" && posOk(msg.lat) && posOk(msg.lon);
}

export function isAck(msg: BoatMessage): msg is Ack {
  return msg.t === MSG_ACK && typeof msg.ok === "boolean";
}
