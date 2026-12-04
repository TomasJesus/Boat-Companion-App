// When is the boat data "live" and when is it stale? Telemetry comes about once a second; if
// none has arrived for STALE_AFTER_MS, every value is shown greyed out with its age.

import type { AppState } from "./store";

export const STALE_AFTER_MS = 3000;

/** Age of the latest telemetry in ms, or null when there is none. */
export function telAge(state: AppState, nowMs: number): number | null {
  return state.telPcMs === null ? null : Math.max(0, nowMs - state.telPcMs);
}

/** True when the app can trust the shown boat state as current. */
export function isLive(state: AppState, nowMs: number): boolean {
  const age = telAge(state, nowMs);
  return state.socket === "open" && state.linkConnected && age !== null && age <= STALE_AFTER_MS;
}

/** "0.8 s", "42 s", "3 min", "2 h". */
export function formatAge(ms: number): string {
  if (ms < 10_000) return (ms / 1000).toFixed(1) + " s";
  if (ms < 120_000) return Math.round(ms / 1000) + " s";
  if (ms < 7_200_000) return Math.round(ms / 60_000) + " min";
  return Math.round(ms / 3_600_000) + " h";
}
