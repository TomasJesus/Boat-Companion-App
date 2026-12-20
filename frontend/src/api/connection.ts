// The one module that talks to the backend: the live WebSocket and the REST calls.
// Pages never fetch on their own; they call these functions.

import type { BoatRoute, Envelope } from "./envelopes";
import type { DownloadResult, ExportKind, RunMeta, RunReview } from "./runs";
import { isAck, type Command } from "./protocol";
import type { Store } from "../state/store";

const RECONNECT_MS = 1000;
const ANSWER_TIMEOUT_MS = 5000;
const EARLY_ACKS = 20; // acks kept until their cmd_sent arrives (see handle)

/** The outcome of one command: the boat's answer, or why it never got one. */
export interface CommandResult {
  ok: boolean;
  why?: string; // the boat's "why" (refused) or the app's reason (not sent / no answer)
  notSent?: boolean; // true when it never reached the boat
  noAnswer?: boolean; // sent, but no answer came in time (it may still have been done)
}

/** "not sent", "no answer" or "refused": what to call a failed command. */
export function failWord(r: CommandResult): string {
  return r.notSent ? "not sent" : r.noAnswer ? "no answer" : "refused";
}

interface Pending {
  t: string;
  resolve: (result: CommandResult) => void;
  timer: ReturnType<typeof setTimeout>;
  id: number | null; // known once the backend has sent it
}

export class Connection {
  private socket: WebSocket | null = null;
  private nextRef = 1;
  private pending = new Map<string, Pending>(); // by our reference
  // The boat can answer before the backend tells us the command's id (a BLE write returns
  // after the answer arrived): keep those answers until the id comes.
  private early = new Map<number, { cmd?: string; ok: boolean; why?: string }>();
  private stopped = false;

  constructor(private store: Store, private url = defaultUrl()) {}

  start(): void {
    this.stopped = false;
    this.open();
  }

  stop(): void {
    this.stopped = true;
    this.socket?.close();
  }

  private open(): void {
    this.store.setSocket("connecting");
    const socket = new WebSocket(this.url);
    this.socket = socket;
    socket.onopen = () => this.store.setSocket("open");
    socket.onmessage = (event) => {
      let env: Envelope;
      try {
        env = JSON.parse(String(event.data)) as Envelope;
      } catch {
        console.warn("unreadable message from the backend", event.data);
        return; // bad messages never crash the app
      }
      this.handle(env);
    };
    socket.onclose = () => {
      this.socket = null;
      this.early.clear(); // ids restart with a new backend
      this.store.setSocket("closed");
      this.failAll("the app lost its backend");
      if (!this.stopped) setTimeout(() => this.open(), RECONNECT_MS);
    };
  }

  /** Feed one envelope (public for tests). */
  handle(env: Envelope): void {
    if (env.kind === "cmd_sent") {
      const p = env.ref ? this.pending.get(env.ref) : undefined;
      if (p && env.ref) {
        p.id = env.id;
        const ack = this.early.get(env.id);
        if (ack && (ack.cmd === undefined || ack.cmd === p.t)) {
          this.early.delete(env.id);
          this.finish(env.ref, { ok: ack.ok, why: ack.why });
        }
      }
    } else if (env.kind === "cmd_failed") {
      if (env.ref) this.finish(env.ref, { ok: false, why: env.why, notSent: true });
    } else if (env.kind === "rx" && isAck(env.msg)) {
      const ack = env.msg;
      let matched = false;
      for (const [ref, p] of this.pending) {
        if (p.id !== null && p.id === ack.id) {
          this.finish(ref, { ok: ack.ok, why: ack.why });
          matched = true;
        }
      }
      if (!matched && typeof ack.id === "number" && [...this.pending.values()].some((p) => p.id === null)) {
        this.early.set(ack.id, { cmd: typeof ack.cmd === "string" ? ack.cmd : undefined, ok: ack.ok, why: ack.why });
        if (this.early.size > EARLY_ACKS) this.early.delete(this.early.keys().next().value as number);
      }
    }
    this.store.apply(env);
  }

  /** Ask the backend to send a command; resolves with the boat's answer. */
  command(t: Command, args?: Record<string, unknown>): Promise<CommandResult> {
    const ref = "c" + this.nextRef++;
    return new Promise((resolve) => {
      if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
        resolve({ ok: false, why: "the app is not connected to its backend", notSent: true });
        return;
      }
      const timer = setTimeout(() => this.finish(ref, { ok: false, why: "no answer from the boat", noAnswer: true }), ANSWER_TIMEOUT_MS);
      this.pending.set(ref, { t, resolve, timer, id: null });
      this.socket.send(JSON.stringify({ kind: "cmd", t, ref, args }));
    });
  }

  /** E-STOP: the backend owns the re-sending; the result is shown from the "estop" state. */
  estop(): boolean {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify({ kind: "cmd", t: "estop" }));
    return true;
  }

  /** A note for the session log. False when the backend is not connected. */
  note(text: string): boolean {
    return this.sendKind("note", text);
  }

  /** The sample label, written in front of every log line from now on (never sent to the boat). */
  label(text: string): boolean {
    return this.sendKind("label", text);
  }

  private sendKind(kind: string, text: string): boolean {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify({ kind, text }));
    return true;
  }

  private finish(ref: string, result: CommandResult): void {
    const p = this.pending.get(ref);
    if (!p) return;
    clearTimeout(p.timer);
    this.pending.delete(ref);
    p.resolve(result);
  }

  private failAll(why: string): void {
    for (const ref of [...this.pending.keys()]) this.finish(ref, { ok: false, why, notSent: true });
  }
}

function defaultUrl(): string {
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  return `${scheme}://${location.host}/ws`;
}

// ---- REST ----

/** `body` is sent as JSON; `raw` as it is (a file's text). */
async function call<T>(method: string, path: string, body?: unknown, raw?: string): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers: raw !== undefined ? { "Content-Type": "text/plain; charset=utf-8" } : body === undefined ? undefined : { "Content-Type": "application/json" },
      body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
    });
  } catch {
    throw new Error("the app's backend is not reachable");
  }
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = data && typeof data === "object" && "detail" in data ? String((data as { detail: unknown }).detail) : response.statusText;
    throw new Error(detail);
  }
  return data as T;
}

export interface RouteFileInfo {
  file: string;
  name: string;
  modified_ms: number;
  draft: boolean | null;
  unreadable?: boolean;
}

/** A place found by the search (backend -> Nominatim). bbox: [south, north, west, east]. */
export interface Place {
  name: string;
  lat: number;
  lon: number;
  bbox: [number, number, number, number] | null;
}

export const api = {
  listRoutes: () => call<{ routes: RouteFileInfo[] }>("GET", "/api/routes").then((r) => r.routes),
  loadRoute: (file: string) => call<unknown>("GET", "/api/routes/" + encodeURIComponent(file)),
  saveRoute: (name: string, geojson: unknown) => call<{ file: string }>("PUT", "/api/routes/" + encodeURIComponent(name), geojson),
  uploadRoute: (route: Omit<BoatRoute, "id">) => call<{ ok: boolean; route: string; why?: string }>("POST", "/api/route/upload", route),
  geocode: (q: string) => call<{ results: Place[] }>("GET", "/api/geocode?q=" + encodeURIComponent(q)).then((r) => r.results),
  simSpeed: (timeFactor: number) => call<{ time_factor: number }>("POST", "/api/sim/speed", { time_factor: timeFactor }),
  simRange: (inRange: boolean) => call<{ in_range: boolean }>("POST", "/api/sim/range", { in_range: inRange }),
  simBoat: (set: { gps?: boolean; sd?: boolean }) => call<{ gps: boolean; sd: boolean }>("POST", "/api/sim/boat", set),
  // Runs (stored in the data folder's runs\)
  listRuns: () => call<{ runs: RunMeta[] }>("GET", "/api/runs").then((r) => r.runs),
  getRun: (id: string) => call<RunReview>("GET", "/api/runs/" + encodeURIComponent(id)),
  downloadRun: (id: string) => call<DownloadResult>("POST", `/api/runs/${encodeURIComponent(id)}/download`),
  importRun: (fileName: string, text: string) => call<RunMeta & { already?: boolean }>("POST", "/api/runs/import?name=" + encodeURIComponent(fileName), undefined, text),
  openRunFolder: (id: string) => call<{ folder: string }>("POST", `/api/runs/${encodeURIComponent(id)}/open`),
  exportUrl: (id: string, kind: ExportKind) => `/api/runs/${encodeURIComponent(id)}/export/${kind}`,
  simSdUrl: (id: string) => "/api/sim/sd/" + encodeURIComponent(id), // simulator only
};
