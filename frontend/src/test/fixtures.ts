// Shared test data: a small route near the simulator's home (Sønderborg).

import type { Envelope } from "../api/envelopes";
import type { LatLon, Telemetry } from "../api/protocol";
import { emptyPlan, type Plan } from "../route/model";
import { proposeFence } from "../route/fence";
import { sequence } from "../route/model";

export const S: LatLon = [54.91, 9.782];
export const W1: LatLon = [54.9113, 9.783];
export const W2: LatLon = [54.9117, 9.785];
export const E: LatLon = [54.91, 9.7876];

export function goodPlan(): Plan {
  const plan: Plan = { ...emptyPlan("Test"), start: S, wp: [W1, W2], end: E };
  return { ...plan, fence: proposeFence(sequence(plan), 20) };
}

export function tel(fields: Partial<Telemetry> = {}): Telemetry {
  return { t: "tel", ms: 1000, arm: "disarmed", mode: "idle", lat: S[0], lon: S[1], fix: true, hdg: 0, spd: 0, bat: 90, route: null, wp: -1, clock: "gps", smp: 0, sd: true, ...fields };
}

export function rxTel(pcMs: number, fields: Partial<Telemetry> = {}): Envelope {
  const msg = tel(fields);
  return { kind: "rx", pc_ms: pcMs, line: JSON.stringify(msg), msg };
}

export function statusEnv(connected = true): Envelope {
  return {
    kind: "status", app: "0.1", proto: 1, session: { state: "ready", why: null },
    link: { kind: "sim", description: "simulated boat", connected, sim: { in_range: true } },
    data_dir: null, log_file: null, log_error: null,
    boat: { hello: null, tel: null, tel_pc_ms: null },
    estop: { state: "idle", id: null, attempts: 0, since_ms: null },
    upload: null, boat_route: null,
  };
}
