import { describe, expect, it } from "vitest";
import { calKey, calProgress, emptySensor, reduceSensor, MAX_SAMPLES, type SensorData } from "./sensor";

// v1 sensor messages (PROTOCOL.md section 9)
const state = (fields = {}) => ({ t: "sensor", found: true, busy: false, testing: false, calibrating: false, cal_pct: 0, cal_stored: true, cal_ok: true, led: "off", led_pct: 0, gain: 7, pct: 50, fs: 18000, ...fields });
const reading = (fields = {}) => ({ t: "reading", ms: 5, src: "single", phase: "", led: "blue", led_pct: 60, gain: 7, fs: 18000, sat: Array(10).fill(0), ch: Array(10).fill(100), ...fields });
const srun = (run: number, says: string, runs = 9, reason = "") => ({ t: "srun", ms: run, run, runs, pass: run > 1 ? 1 : 0, gain: 7, pb: 50, pa: 50, sat: false, says, reason, cal: true, cyano: 120, cyano_min: 100 });
const sample = (n: number, says: string, ms = 1000 + n) => ({ t: "sample", ms, n, lat: 54.91, lon: 9.78, fix: true, says, text: says, reason: "", cyano: 10, cyano_min: 100 });
const apply = (...msgs: object[]): SensorData => msgs.reduce((s: SensorData, m) => reduceSensor(s, m as never), emptySensor());

describe("sensor data", () => {
  it("keeps what the boat reports", () => {
    const s = apply(state({ led: "blue", led_pct: 60 }), reading());
    expect(s.state?.led).toBe("blue");
    expect(s.reading?.led_pct).toBe(60);
  });

  it("ignores malformed sensor messages", () => {
    const s = apply(state(), { t: "reading", ms: 2, ch: [1, 2, 3] }, { t: "sensor", led: 5 }, { t: "sample", n: "x" });
    expect(s.reading).toBeNull();
    expect(s.state?.led).toBe("off");
    expect(s.samples).toEqual([]);
  });

  it("collects the runs of a test; run 1 starts a new test", () => {
    const s = apply(srun(1, "cyano"), srun(2, "uncertain", 9, "near_threshold"), srun(2, "uncertain", 9, "near_threshold"));
    expect(s.runs.map((r) => [r.run, r.says, r.reason])).toEqual([[1, "cyano", ""], [2, "uncertain", "near_threshold"]]);
    expect(apply(srun(1, "cyano"), srun(2, "cyano"), srun(1, "clear", 1)).runs.map((r) => r.says)).toEqual(["clear"]);
  });

  it("keeps final answers, newest first, once each", () => {
    const s = apply(sample(1, "clear"), sample(2, "cyano"), sample(2, "cyano"));
    expect(s.samples.map((d) => d.n)).toEqual([2, 1]);
    const many = apply(...Array.from({ length: MAX_SAMPLES + 5 }, (_, i) => sample(i + 1, "clear")));
    expect(many.samples.length).toBe(MAX_SAMPLES);
  });

  it("shows calibration progress only while the boat says it calibrates", () => {
    expect(calProgress(apply(state({ busy: true, calibrating: true, cal_pct: 35 })))).toBe(35);
    expect(calProgress(apply(state()))).toBeNull();
  });

  it("stores calibration points by setting", () => {
    const s = apply({ t: "calpt", led: "blue", gain: 7, pct: 50, status: "o", min: 40 });
    expect(s.calPoints[calKey("blue", 7, 50)].min).toBe(40);
    const cal = apply({ t: "cal", stored: true, usable_b: 100, usable_a: 90, blue: Array(11).fill("oooooooooo"), amber: Array(11).fill("oooooooooo") }).cal;
    expect(cal?.usable_b).toBe(100);
  });
});
