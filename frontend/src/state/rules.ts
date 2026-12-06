// UI decisions from the boat's reported state (PLAN.md 4.9). Pure and tested:
// - Arm: one click, needs a known route on the boat. Never automatic. After a "no GPS fix"
//   refusal an "arm without GPS fix" box appears (indoor tests), gone after 30 s.
// - Start: only once the boat reports armed; asks once.
// - Disarm: one click while armed. E-STOP: always pressable, label shows what the boat confirmed.
// - View: to Live when the boat reports ARMED; never back by itself.
// - Sensor: buttons follow the sensor state the boat reports; the boat still decides (refusals).
// - Runs: download / list only with a live link; one download at a time.
// - Outcome: how the last mission ended (the boat's events), highlighted until the next arming.

import { ARM_ARMED, ARM_DISARMED, EV_DISARMED, EV_ESTOP, EV_FENCE, EV_MISSION_DONE, EV_STOPPED, MODE_READY, MODE_STOPPED } from "../api/protocol";
import type { EstopInfo } from "../api/envelopes";
import { fmtClock } from "../ui/format";
import { formatAge, isLive } from "./stale";
import type { AppState } from "./store";

export interface ButtonState {
  enabled: boolean;
  reason: string; // why it is disabled ("" when enabled); shown as the button's tooltip
}

const yes: ButtonState = { enabled: true, reason: "" };
const no = (reason: string): ButtonState => ({ enabled: false, reason });

function estopPending(state: AppState): boolean {
  return state.estop.state === "sending" || state.estop.state === "unreachable";
}

/** Why the boat cannot take commands right now, or null when it can. */
function linkProblem(state: AppState, nowMs: number): string | null {
  if (state.socket !== "open") return "the app has no connection to its backend";
  if (!state.linkConnected) return "the boat is not connected";
  if (!isLive(state, nowMs)) return "no fresh data from the boat";
  if (state.session.state === "failed") return "not signed in to the boat: " + (state.session.why ?? "no answer");
  if (state.session.state !== "ready") return "signing in to the boat…";
  return null;
}

/** Download / resume a run from the boat. The boat refuses a run it is still recording. */
export function downloadButton(state: AppState, nowMs: number): ButtonState {
  const problem = linkProblem(state, nowMs);
  if (problem) return no(problem);
  if (state.download?.state === "sending") return no("a download is running");
  return yes;
}

/** Ask the boat for its runs. */
export function runsListButton(state: AppState, nowMs: number): ButtonState {
  const problem = linkProblem(state, nowMs);
  return problem ? no(problem) : yes;
}

export function uploadButton(state: AppState, nowMs: number, checksPass: boolean): ButtonState {
  if (!checksPass) return no("fix the failing checks first");
  const problem = linkProblem(state, nowMs);
  if (problem) return no(problem);
  if (state.tel?.arm !== ARM_DISARMED) return no("the boat must be disarmed to take a new route");
  if (state.upload?.state === "sending") return no("an upload is running");
  return yes;
}

/** `routeReady`: the route on the boat is known (Plan view: and is this plan). */
export function armButton(state: AppState, nowMs: number, routeReady: boolean): ButtonState {
  const problem = linkProblem(state, nowMs);
  if (problem) return no(problem);
  const tel = state.tel!;
  if (tel.arm === ARM_ARMED) return no("already armed");
  if (!tel.route) return no("no route on the boat: upload one first");
  if (!routeReady) return no("upload this plan to the boat first");
  if (tel.sd === false) return no("the boat's SD card is missing or not working");
  if (estopPending(state)) return no("an E-STOP is still waiting for the boat");
  return yes;
}

// ---- Arm without a GPS fix (PROTOCOL.md 5.3) ----

export const NO_FIX_OPTION_MS = 30_000; // the box clears itself after this

/** Show the "arm without GPS fix" box: only after the boat refused arm for no fix
 *  (`refusedMs`), while disarmed and connected, and for 30 s from then. */
export function noFixOption(state: AppState, nowMs: number, refusedMs: number | null): boolean {
  if (refusedMs === null || nowMs - refusedMs > NO_FIX_OPTION_MS) return false;
  return state.linkConnected && state.tel?.arm !== ARM_ARMED;
}

export function startButton(state: AppState, nowMs: number): ButtonState {
  const problem = linkProblem(state, nowMs);
  if (problem) return no(problem);
  const tel = state.tel!;
  if (tel.arm !== ARM_ARMED) return no("arm the boat first");
  if (tel.mode !== MODE_READY) return no(`the boat is ${tel.mode}`);
  if (tel.sd === false) return no("the boat's SD card is missing or not working");
  return yes;
}

export function disarmButton(state: AppState): ButtonState {
  if (state.socket !== "open") return no("the app has no connection to its backend");
  if (!state.linkConnected) return no("the boat is not connected: only E-STOP is kept and sent when it is back");
  if (state.tel?.arm !== ARM_ARMED) return no("the boat is not armed");
  return yes;
}

// ---- Mission view ----

export type MissionView = "plan" | "live";

export function initialView(arm: string | null | undefined): MissionView {
  return arm === ARM_ARMED ? "live" : "plan";
}

/** The view after a telemetry update: Live when the boat has just reported ARMED. */
export function viewAfter(current: MissionView, previousArm: string | null | undefined, arm: string | null | undefined): MissionView {
  if (arm === ARM_ARMED && previousArm !== ARM_ARMED) return "live";
  return current;
}

// ---- E-STOP label ----

export interface EstopLabel {
  title: string;
  sub: string;
  look: "ready" | "sending" | "unreachable" | "confirmed" | "stopped" | "nolink";
}

export const ESTOP_CONFIRMED_SHOW_MS = 5000; // "E-STOP CONFIRMED", then "STOPPED" until armed

export function estopLabel(estop: EstopInfo, socketOpen: boolean, linkConnected: boolean, nowMs: number): EstopLabel {
  switch (estop.state) {
    case "sending":
      return { title: "E-STOP SENT", sub: `re-sending… (${estop.attempts})`, look: "sending" };
    case "unreachable":
      return { title: "E-STOP PENDING", sub: socketOpen ? "can't reach the boat" : "app offline", look: "unreachable" };
    case "confirmed": {
      const age = estop.since_ms === null ? null : Math.max(0, nowMs - estop.since_ms);
      if (age !== null && age < ESTOP_CONFIRMED_SHOW_MS) return { title: "E-STOP CONFIRMED", sub: `boat stopped · ${formatAge(age)} ago`, look: "confirmed" };
      return { title: "STOPPED", sub: "", look: "stopped" };
    }
    default:
      if (!socketOpen) return { title: "E-STOP", sub: "app offline: can't send", look: "nolink" };
      if (!linkConnected) return { title: "E-STOP", sub: "boat out of reach", look: "nolink" };
      return { title: "E-STOP", sub: "", look: "ready" };
  }
}

// ---- Mission outcome (Live view banner) ----

export interface Outcome {
  title: string;
  sub: string;
  look: "good" | "warn" | "bad";
}

/** How the last mission ended, from the boat's event; mode STOPPED alone also counts
 *  (the event may have been sent out of range). Null while armed or when nothing happened. */
export function missionOutcome(state: AppState): Outcome | null {
  if (state.tel?.arm === ARM_ARMED) return null;
  const end = state.missionEnd;
  const at = end ? fmtClock(end.pcMs) : "";
  switch (end?.what) {
    case EV_MISSION_DONE:
      return { title: "MISSION COMPLETE", sub: `end point reached · ${at}`, look: "good" };
    case EV_ESTOP:
      return { title: "STOPPED BY E-STOP", sub: at, look: "bad" };
    case EV_FENCE:
      return { title: "STOPPED: LEFT THE GEOFENCE", sub: at, look: "bad" };
    case EV_DISARMED:
      return { title: "MISSION ABANDONED", sub: `disarmed · ${at}`, look: "warn" };
    case EV_STOPPED:
      return { title: "STOPPED BY THE BOAT", sub: [end?.text, at].filter(Boolean).join(" · "), look: "bad" };
  }
  if (state.tel?.mode === MODE_STOPPED) return { title: "STOPPED", sub: "", look: "bad" };
  return null;
}

// ---- Sensor page ----

export type SensorAction = "led" | "read" | "test" | "cal" | "stop" | "set" | "get";

/** Which sensor commands make sense now. Anything else the boat may still refuse (shown inline). */
export function sensorButtons(state: AppState, nowMs: number): Record<SensorAction, ButtonState> {
  const all = (b: ButtonState): Record<SensorAction, ButtonState> => ({ led: b, read: b, test: b, cal: b, stop: b, set: b, get: b });
  const problem = linkProblem(state, nowMs);
  if (problem) return all(no(problem));
  const st = state.sensor.state;
  if (!st) return { ...all(no("no sensor state from the boat yet")), get: yes };
  if (state.tel?.arm === ARM_ARMED) {
    return { ...all(no("the boat is armed: it measures on its own")), get: yes };
  }
  const busy = st.busy ? no(st.calibrating ? "a calibration is running" : "a test is running") : yes;
  const working = st.found ? busy : no("the sensor is not working");
  return {
    led: busy, set: busy, read: working, test: working, cal: working, // the LEDs work without the AS7341
    stop: st.busy ? yes : no("nothing is running"),
    get: yes,
  };
}
