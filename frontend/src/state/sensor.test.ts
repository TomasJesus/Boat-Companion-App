import { describe, expect, it } from "vitest";
import { calProgress, emptySensor, reduceSensor, MAX_SAMPLES, type SensorData } from "./sensor";

const state = (fields = {}) => ({ t: "sensor", led: "off", duty: { blue: 60, amber: 40 }, busy: false, calibrating: false, cal: true, cal_match: true, gain: "64x", fs: 18000, sensor_ok: true, ...fields });
const test = (seq: number, run: number, runs = 9) => ({ t: "test", seq, ms: 1, kind: "sample", run, runs, pass: run > 1 ? 1 : 0, gain: "64x", duty: { blue: 60, amber: 40 }, sat: false });
const detect = (test_seq: number, st: string, why = {}) => ({ t: "detect", ms: 1000 + test_seq, test_seq, state: st, label: st, why });
const apply = (...msgs: object[]): SensorData => msgs.reduce((s: SensorData, m) => reduceSensor(s, m as never), emptySensor());

describe("sensor data", () => {
  it("keeps what the boat reports", () => {
    const s = apply(state({ led: "blue" }), { t: "reading", seq: 1, ms: 5, src: "single", led: "blue", duty: 60, gain: "64x", fs: 18000, sat: Array(10).fill(0), ch: Array(10).fill(100) });
    expect(s.state?.led).toBe("blue");
    expect(s.reading?.seq).toBe(1);
  });

  it("ignores malformed sensor messages", () => {
    const s = apply(state(), { t: "reading", seq: 2, ch: [1, 2, 3] }, { t: "sensor", led: 5 });
    expect(s.reading).toBeNull();
    expect(s.state?.led).toBe("off");
  });

  it("collects the runs of a test with what each run said", () => {
    const s = apply(test(1, 1), detect(1, "confirm", { run_state: "cyano" }), test(2, 2), detect(2, "confirm", { run_state: "uncertain", run_reason: "near_threshold" }));
    expect(s.runs.map((r) => [r.run, r.says, r.reason])).toEqual([[1, "cyano", null], [2, "uncertain", "near_threshold"]]);
    expect(apply(test(1, 1), test(2, 2), test(3, 1)).runs.map((r) => r.testSeq)).toEqual([3]); // a new test
  });

  it("keeps final answers only, newest first, once each", () => {
    const s = apply(detect(1, "clear"), detect(2, "confirm"), detect(3, "cyano"), detect(3, "cyano"));
    expect(s.samples.map((d) => d.test_seq)).toEqual([3, 1]);
    const many = apply(...Array.from({ length: MAX_SAMPLES + 5 }, (_, i) => detect(i + 1, "clear")));
    expect(many.samples.length).toBe(MAX_SAMPLES);
  });

  it("shows calibration progress only while the boat says it calibrates", () => {
    const step = { t: "test", seq: 5, ms: 1, kind: "cal", step: 40, steps: 110, pct: 35, gain: "4x", duty: { blue: 10, amber: 10 }, sat: false };
    expect(calProgress(apply(state({ busy: true, calibrating: true }), step))).toEqual([35, 40, 110]);
    expect(calProgress(apply(step, state()))).toBeNull();
  });

  it("stores calibration points by setting", () => {
    const s = apply({ t: "calpt", led: "blue", gain: "64x", duty: 50, status: "ok", min_pct: 40 });
    expect(s.calPoints["blue|64x|50"].min_pct).toBe(40);
  });
});
