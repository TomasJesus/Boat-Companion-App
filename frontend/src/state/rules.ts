// Decisions the UI makes from the boat's reported state (docs/PLAN.md 4.9). Pure functions,
// unit-tested, so the safety-relevant rules are in one readable place:
//
// - Arm: one click, only with a known route on the boat. Never automatic.
// - Start: only once the boat REPORTS armed and ready; the page asks once (the only dialog).
// - Disarm: one click, whenever the boat reports armed.
// - E-STOP: always pressable; its label shows what the boat confirmed, not what was sent.
// - Mission view: switches to Live when the boat reports ARMED; it never switches back by
//   itself (after disarm / E-stop / the end it keeps showing where the boat is).

import { ARM_ARMED, ARM_DISARMED, MODE_READY } from "../api/protocol";
import type { EstopInfo } from "../api/envelopes";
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
  return null;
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
  if (estopPending(state)) return no("an E-STOP is still waiting for the boat");
  return yes;
}

export function startButton(state: AppState, nowMs: number): ButtonState {
  const problem = linkProblem(state, nowMs);
  if (problem) return no(problem);
  const tel = state.tel!;
  if (tel.arm !== ARM_ARMED) return no("arm the boat first");
  if (tel.mode !== MODE_READY) return no(`the boat is ${tel.mode}`);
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
  look: "ready" | "sending" | "unreachable" | "confirmed" | "nolink";
}

export function estopLabel(estop: EstopInfo, socketOpen: boolean, linkConnected: boolean, nowMs: number): EstopLabel {
  switch (estop.state) {
    case "sending":
      return { title: "E-STOP SENT", sub: `re-sending… (${estop.attempts})`, look: "sending" };
    case "unreachable":
      return { title: "E-STOP PENDING", sub: socketOpen ? "can't reach the boat" : "app offline", look: "unreachable" };
    case "confirmed": {
      const since = estop.since_ms === null ? "" : ` · ${formatAge(Math.max(0, nowMs - estop.since_ms))} ago`;
      return { title: "E-STOP CONFIRMED", sub: "boat stopped" + since, look: "confirmed" };
    }
    default:
      if (!socketOpen) return { title: "E-STOP", sub: "app offline: can't send", look: "nolink" };
      if (!linkConnected) return { title: "E-STOP", sub: "boat out of reach", look: "nolink" };
      return { title: "E-STOP", sub: "", look: "ready" };
  }
}
