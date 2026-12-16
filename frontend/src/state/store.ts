// The app's picture of the boat, built only from what the backend forwards.
// `reduce` is pure (state + envelope -> state); Store holds the state and notifies views.

import type { BoatRoute, DownloadInfo, EstopInfo, Envelope, SessionInfo, UploadInfo } from "../api/envelopes";
import {
  ARM_ARMED,
  EV_DISARMED,
  EV_ESTOP,
  EV_FENCE,
  EV_MISSION_DONE,
  EV_M_TEST,
  EV_STARTED,
  EV_STOPPED,
  MODE_MISSION,
  MSG_EVENT,
  MSG_HELLO,
  isBoatCfg,
  isMotor,
  isTelemetry,
  runsList,
  telPos,
  type BoatCfg,
  type BoatRunInfo,
  type Hello,
  type LatLon,
  type Motor,
  type Telemetry,
} from "../api/protocol";
import { emptySensor, isSensorType, reduceSensor, type SensorData } from "./sensor";

export type SocketState = "connecting" | "open" | "closed";

export interface LogLine {
  pcMs: number;
  kind: "RX" | "TX" | "BAD" | "INFO" | "WARN" | "NOTE" | "LABEL";
  text: string;
}

export interface AppState {
  socket: SocketState; // browser <-> backend
  linkKind: string | null; // "sim" or "ble"
  demo: boolean; // the online demo: simulated boat on a shared server
  linkConnected: boolean; // backend <-> boat
  linkText: string;
  linkSincePcMs: number | null; // when the link last came up
  simInRange: boolean | null; // simulator only
  simTimeFactor: number | null; // simulator only: simulated time × this
  simGps: boolean | null; // simulator only: the GPS has a fix
  simSd: boolean | null; // simulator only: the SD card works
  session: SessionInfo; // the backend's session with the boat (key, time)
  logFile: string | null;
  label: string; // the sample label in front of every log line
  proto: number | null;
  hello: Hello | null;
  tel: Telemetry | null;
  boatCfg: BoatCfg | null; // the boat code's settings (b_cfg); null without a link or settings
  motorTest: Motor; // the motor under test, as the boat reports it (m_test events)
  telPcMs: number | null; // when the last telemetry arrived (backend clock, ms)
  estop: EstopInfo;
  upload: UploadInfo | null;
  boatRoute: BoatRoute | null;
  missionStartPcMs: number | null; // the boat's "started" event, if seen
  missionEnd: { what: string; text: string; pcMs: number } | null; // how the boat last stopped; cleared when armed
  track: LatLon[]; // positions while on a mission (since the last start seen by this page)
  sensor: SensorData;
  boatRuns: BoatRunInfo[] | null; // the boat's last "runs" answer; null until asked
  download: DownloadInfo | null; // the last run download
  messages: LogLine[]; // the newest lines, for the Messages list
  rx: number;
  tx: number;
  bad: number;
}

export const MAX_MESSAGES = 1000;
export const MAX_TRACK = 20000;

export function initialState(): AppState {
  return {
    socket: "connecting",
    linkKind: null,
    demo: false,
    linkConnected: false,
    linkText: "",
    linkSincePcMs: null,
    simInRange: null,
    simTimeFactor: null,
    simGps: null,
    simSd: null,
    session: { state: "none", why: null },
    logFile: null,
    label: "unlabelled",
    proto: null,
    hello: null,
    tel: null,
    boatCfg: null,
    motorTest: "off",
    telPcMs: null,
    estop: { state: "idle", id: null, attempts: 0, since_ms: null },
    upload: null,
    boatRoute: null,
    missionStartPcMs: null,
    missionEnd: null,
    track: [],
    sensor: emptySensor(),
    boatRuns: null,
    download: null,
    messages: [],
    rx: 0,
    tx: 0,
    bad: 0,
  };
}

function addLine(state: AppState, line: LogLine): LogLine[] {
  const messages = [...state.messages, line];
  return messages.length > MAX_MESSAGES ? messages.slice(-MAX_MESSAGES) : messages;
}

/** Events that end a mission. A plain disarm only counts while on a mission. */
function isStop(what: unknown, state: AppState): boolean {
  if (what === EV_MISSION_DONE || what === EV_ESTOP || what === EV_FENCE || what === EV_STOPPED) return true;
  return what === EV_DISARMED && state.tel?.mode === MODE_MISSION;
}

/** Apply one envelope from the backend. Unknown envelopes leave the state unchanged. */
export function reduce(state: AppState, env: Envelope): AppState {
  switch (env.kind) {
    case "status":
      return {
        ...state,
        linkKind: env.link.kind,
        demo: env.demo === true,
        linkConnected: env.link.connected,
        linkText: env.link.description,
        linkSincePcMs: env.link.since_ms ?? null,
        label: env.label ?? state.label,
        // The backend's sensor picture replaces ours (it saw every message).
        sensor: (env.sensor ?? []).reduce(reduceSensor, emptySensor()),
        simInRange: env.link.sim ? env.link.sim.in_range : null,
        simTimeFactor: env.link.sim ? env.link.sim.time_factor ?? 1 : null,
        simGps: env.link.sim?.gps ?? null,
        simSd: env.link.sim?.sd ?? null,
        session: env.session ?? { state: "none", why: null },
        logFile: env.log_file,
        proto: env.proto,
        hello: env.boat.hello,
        tel: env.boat.tel,
        boatCfg: isBoatCfg(env.boat.cfg) ? env.boat.cfg : null,
        motorTest: isMotor(env.boat.m_test) ? env.boat.m_test : "off",
        telPcMs: env.boat.tel_pc_ms,
        estop: env.estop,
        upload: env.upload,
        boatRoute: env.boat_route,
        boatRuns: env.boat_runs ? runsList(env.boat_runs) : null,
        download: env.download ?? null,
      };
    case "rx": {
      const next: AppState = {
        ...state,
        rx: state.rx + 1,
        messages: addLine(state, { pcMs: env.pc_ms, kind: "RX", text: env.line }),
      };
      const msg = env.msg;
      if (isTelemetry(msg)) {
        next.tel = msg;
        next.telPcMs = env.pc_ms;
        if (msg.arm === ARM_ARMED) next.missionEnd = null;
        const pos = telPos(msg);
        if (msg.mode === MODE_MISSION && pos) {
          const last = next.track[next.track.length - 1];
          if (!last || last[0] !== pos[0] || last[1] !== pos[1]) next.track = [...next.track, pos].slice(-MAX_TRACK);
        }
      } else if (msg.t === MSG_HELLO) {
        next.hello = msg as Hello;
      } else if (isBoatCfg(msg)) {
        next.boatCfg = msg;
      } else if (msg.t === MSG_EVENT && msg.what === EV_M_TEST && isMotor(msg.text)) {
        next.motorTest = msg.text;
      } else if (msg.t === MSG_EVENT && msg.what === EV_STARTED) {
        // A new mission: a new track, starting where the boat is now.
        next.missionStartPcMs = env.pc_ms;
        const pos = telPos(state.tel);
        next.track = pos ? [pos] : [];
      } else if (msg.t === MSG_EVENT && isStop(msg.what, state)) {
        next.missionEnd = { what: msg.what as string, text: typeof msg.text === "string" ? msg.text : "", pcMs: env.pc_ms };
      } else if (isSensorType(msg.t)) {
        next.sensor = reduceSensor(state.sensor, msg);
      }
      return next;
    }
    case "bad_rx":
      return { ...state, bad: state.bad + 1, messages: addLine(state, { pcMs: env.pc_ms, kind: "BAD", text: env.line }) };
    case "tx":
      return { ...state, tx: state.tx + 1, messages: addLine(state, { pcMs: env.pc_ms, kind: "TX", text: env.line }) };
    case "link":
      return {
        ...state,
        linkConnected: env.connected,
        linkText: env.text,
        linkSincePcMs: env.connected ? env.pc_ms : null,
        boatCfg: env.connected ? state.boatCfg : null, // the boat reports them again after hello
        motorTest: env.connected ? state.motorTest : "off", // the boat ends it when the app is gone
        messages: addLine(state, { pcMs: env.pc_ms, kind: "INFO", text: (env.connected ? "connected: " : "disconnected: ") + env.text }),
      };
    case "link_error":
      return { ...state, messages: addLine(state, { pcMs: env.pc_ms, kind: "WARN", text: env.text }) };
    case "note":
      return { ...state, messages: addLine(state, { pcMs: env.pc_ms, kind: "NOTE", text: env.text }) };
    case "label":
      return { ...state, label: env.text, messages: addLine(state, { pcMs: env.pc_ms, kind: "LABEL", text: env.text }) };
    case "estop":
      return { ...state, estop: { state: env.state, id: env.id, attempts: env.attempts, since_ms: env.since_ms } };
    case "upload":
      return { ...state, upload: { route: env.route, state: env.state, done: env.done, total: env.total, why: env.why } };
    case "boat_route":
      return { ...state, boatRoute: env.route };
    case "session":
      return { ...state, session: { state: env.state, why: env.why } };
    case "boat_runs":
      return { ...state, boatRuns: runsList(env.runs) };
    case "download":
      return { ...state, download: { run: env.run, state: env.state, got: env.got, total: env.total, why: env.why } };
    default:
      return state; // cmd_sent / cmd_failed / error are handled by the connection
  }
}

/** Forget the track, unless the boat is still on a mission. */
export function clearTrack(state: AppState): AppState {
  if (state.tel?.mode === MODE_MISSION || !state.track.length) return state;
  return { ...state, track: [] };
}

type Listener = (state: AppState) => void;

export class Store {
  private current: AppState = initialState();
  private listeners = new Set<Listener>();

  get state(): AppState {
    return this.current;
  }

  apply(env: Envelope): void {
    this.set(reduce(this.current, env));
  }

  set(next: AppState): void {
    this.current = next;
    for (const listener of this.listeners) listener(next);
  }

  clearTrack(): void {
    const next = clearTrack(this.current);
    if (next !== this.current) this.set(next);
  }

  setSocket(socket: SocketState): void {
    if (socket !== this.current.socket) this.set({ ...this.current, socket });
  }

  /** Call `listener` now and on every change. Returns a function that unsubscribes. */
  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.current);
    return () => this.listeners.delete(listener);
  }
}
