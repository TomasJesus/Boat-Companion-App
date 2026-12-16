import { describe, expect, it } from "vitest";
import { rxTel, statusEnv } from "../test/fixtures";
import { MAX_MESSAGES, clearTrack, initialState, reduce, Store, type AppState } from "./store";

function apply(state: AppState, ...envs: Parameters<typeof reduce>[1][]): AppState {
  return envs.reduce(reduce, state);
}

describe("store", () => {
  it("starts with nothing known about the boat", () => {
    const s = initialState();
    expect(s.tel).toBeNull();
    expect(s.linkConnected).toBe(false);
    expect(s.estop.state).toBe("idle");
  });

  it("takes the link and boat state from a status envelope", () => {
    const s = reduce(initialState(), statusEnv(true));
    expect(s.linkKind).toBe("sim");
    expect(s.linkConnected).toBe(true);
    expect(s.simInRange).toBe(true);
  });

  it("shows the arm state the boat reports, and counts messages", () => {
    const s = apply(initialState(), rxTel(1000, { arm: "armed", mode: "ready" }));
    expect(s.tel?.arm).toBe("armed");
    expect(s.telPcMs).toBe(1000);
    expect(s.rx).toBe(1);
    expect(s.messages[0].kind).toBe("RX");
  });

  it("does not take an arm command as the arm state", () => {
    const s = apply(initialState(), rxTel(1000), { kind: "tx", pc_ms: 1001, line: '{"t":"arm","id":1}', msg: { t: "arm", id: 1 } });
    expect(s.tel?.arm).toBe("disarmed");
    expect(s.tx).toBe(1);
  });

  it("collects the track only on a mission and restarts it on 'started'", () => {
    let s = apply(initialState(), rxTel(1, { lat: 1, lon: 1, mode: "ready" }));
    expect(s.track).toEqual([]);
    s = apply(s, { kind: "rx", pc_ms: 2, line: "", msg: { t: "event", ms: 2, what: "started" } });
    expect(s.missionStartPcMs).toBe(2);
    expect(s.track).toEqual([[1, 1]]);
    s = apply(s, rxTel(3, { lat: 2, lon: 2, mode: "mission" }), rxTel(4, { lat: 2, lon: 2, mode: "mission" }), rxTel(5, { lat: 3, lon: 3, mode: "mission" }));
    expect(s.track).toEqual([[1, 1], [2, 2], [3, 3]]); // repeated positions are not added
  });

  it("clears the track, but not during a mission", () => {
    let s = apply(initialState(), { kind: "rx", pc_ms: 1, line: "", msg: { t: "event", ms: 1, what: "started" } });
    s = apply(s, rxTel(2, { lat: 2, lon: 2, mode: "mission" }));
    expect(clearTrack(s)).toBe(s);
    s = apply(s, rxTel(3, { lat: 2, lon: 2, mode: "idle" }));
    expect(clearTrack(s).track).toEqual([]);
  });

  it("knows the simulator's time factor (1 when not given, null without the simulator)", () => {
    expect(apply(initialState(), statusEnv()).simTimeFactor).toBe(1);
    const fast = statusEnv();
    if (fast.kind === "status") fast.link.sim = { in_range: true, time_factor: 10 };
    expect(apply(initialState(), fast).simTimeFactor).toBe(10);
    const real = statusEnv();
    if (real.kind === "status") real.link.sim = undefined;
    expect(apply(initialState(), real).simTimeFactor).toBeNull();
  });

  it("knows when it is the online demo (off unless the backend says so)", () => {
    expect(apply(initialState(), statusEnv()).demo).toBe(false);
    const demo = statusEnv();
    if (demo.kind === "status") demo.demo = true;
    expect(apply(initialState(), demo).demo).toBe(true);
  });

  it("keeps only the newest messages", () => {
    let s = initialState();
    for (let i = 0; i < MAX_MESSAGES + 10; i++) s = reduce(s, { kind: "bad_rx", pc_ms: i, line: "x" + i, problem: "?" });
    expect(s.messages).toHaveLength(MAX_MESSAGES);
    expect(s.messages[s.messages.length - 1].text).toBe("x" + (MAX_MESSAGES + 9));
    expect(s.bad).toBe(MAX_MESSAGES + 10);
  });

  it("follows the E-STOP, upload and route on the boat", () => {
    const s = apply(initialState(),
      { kind: "estop", pc_ms: 1, state: "sending", id: 7, attempts: 2, since_ms: null },
      { kind: "upload", pc_ms: 2, route: "r1", state: "sending", done: 1, total: 3, why: null },
      { kind: "boat_route", pc_ms: 3, route: { id: "r1", start: [1, 1], wp: [[2, 2]], end: [3, 3], fence: [] } });
    expect(s.estop).toEqual({ state: "sending", id: 7, attempts: 2, since_ms: null });
    expect(s.upload?.done).toBe(1);
    expect(s.boatRoute?.id).toBe("r1");
  });

  it("logs link changes", () => {
    const s = reduce(initialState(), { kind: "link", pc_ms: 1, connected: false, text: "out of range" });
    expect(s.linkConnected).toBe(false);
    expect(s.messages[0]).toMatchObject({ kind: "INFO", text: "disconnected: out of range" });
  });

  it("tells subscribers at once and on every change", () => {
    const store = new Store();
    const seen: string[] = [];
    const stop = store.subscribe((s) => seen.push(s.socket));
    store.setSocket("open");
    store.setSocket("open"); // no change, no call
    stop();
    store.setSocket("closed");
    expect(seen).toEqual(["connecting", "open"]);
  });

  it("remembers how the mission ended until the boat is armed again", () => {
    const ev = (pc: number, what: string) => ({ kind: "rx" as const, pc_ms: pc, line: "", msg: { t: "event", ms: pc, what } });
    let s = apply(initialState(), rxTel(1, { arm: "armed", mode: "mission" }), ev(2, "estop"));
    expect(s.missionEnd).toEqual({ what: "estop", text: "", pcMs: 2 });
    s = apply(s, rxTel(3, { arm: "armed", mode: "ready" }));
    expect(s.missionEnd).toBeNull();
    // a plain disarm only counts while on a mission
    s = apply(s, ev(4, "disarmed"));
    expect(s.missionEnd).toBeNull();
  });

  it("routes sensor messages, notes and labels", () => {
    let s = apply(initialState(), { kind: "rx", pc_ms: 1, line: "", msg: { t: "sample", ms: 1, n: 4, lat: null, lon: null, says: "clear", text: "No cyanobacteria", reason: "" } });
    expect(s.sensor.samples[0].n).toBe(4);
    s = apply(s, { kind: "note", pc_ms: 2, text: "hello" }, { kind: "label", pc_ms: 3, text: "site 3" });
    expect(s.label).toBe("site 3");
    expect(s.messages.slice(-2).map((m) => m.kind)).toEqual(["NOTE", "LABEL"]);
  });

  it("keeps the boat's runs list and the download progress", () => {
    const runs = [{ id: "r1", ms: 1, end_ms: 2, lines: 5, len: 300, crc: "abcd1234", done: true }, { bad: true }];
    let s = apply(initialState(), { kind: "boat_runs", pc_ms: 1, runs: runs as never });
    expect(s.boatRuns?.map((r) => r.id)).toEqual(["r1"]); // the unusable entry is left out
    s = apply(s, { kind: "download", pc_ms: 2, run: "r1", state: "sending", got: 25, total: 40, why: null });
    expect(s.download).toEqual({ run: "r1", state: "sending", got: 25, total: 40, why: null });
    const status = statusEnv(true);
    if (status.kind === "status") s = apply(s, { ...status, boat_runs: [], download: null });
    expect(s.boatRuns).toEqual([]);
    expect(s.download).toBeNull();
  });

  it("keeps the boat's settings while the link is up", () => {
    const cfg = { t: "b_cfg", set: { motor_pct: 50 }, min: { motor_pct: 0 }, max: { motor_pct: 100 } };
    let s = apply(initialState(), statusEnv(true), { kind: "rx", pc_ms: 1, line: "", msg: cfg });
    expect(s.boatCfg?.set).toEqual({ motor_pct: 50 });
    s = apply(s, { kind: "rx", pc_ms: 2, line: "", msg: { t: "b_cfg", set: [] } }); // unusable: ignored
    expect(s.boatCfg?.set).toEqual({ motor_pct: 50 });
    s = apply(s, { kind: "link", pc_ms: 3, connected: false, text: "lost" });
    expect(s.boatCfg).toBeNull();
    const status = statusEnv(true);
    if (status.kind === "status") s = apply(s, { ...status, boat: { ...status.boat, cfg: cfg } });
    expect(s.boatCfg?.set.motor_pct).toBe(50);
  });

  it("shows the motor test as the boat reports it", () => {
    const ev = (text: unknown) => ({ kind: "rx" as const, pc_ms: 1, line: "", msg: { t: "event", ms: 1, what: "m_test", text } });
    let s = apply(initialState(), statusEnv(true), ev("left"));
    expect(s.motorTest).toBe("left");
    s = apply(s, ev("both")); // unusable: ignored
    expect(s.motorTest).toBe("left");
    s = apply(s, { kind: "link", pc_ms: 3, connected: false, text: "lost" });
    expect(s.motorTest).toBe("off");
    const status = statusEnv(true);
    if (status.kind === "status") s = apply(s, { ...status, boat: { ...status.boat, m_test: "right" } });
    expect(s.motorTest).toBe("right");
  });
});
