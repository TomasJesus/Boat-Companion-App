// The sensor as the boat reports it (Sensor page, Live / Telemetry "latest sample").
// Pure reducer: sensor message in, new SensorData out. Nothing here judges sensor data.

import {
  MSG_CAL,
  MSG_CALPT,
  MSG_DETECT,
  MSG_READING,
  MSG_SENSOR,
  MSG_TEST,
  sensorMessage,
  type BoatMessage,
  type CalPoint,
  type CalSummary,
  type Detect,
  type Reading,
  type SensorState,
  type SensorTest,
} from "../api/protocol";

export const MAX_SAMPLES = 50;
const MAX_RUNS = 20;

/** One run of the current test, with what the boat said about that run alone. */
export interface RunRow {
  testSeq: number;
  run: number;
  runs: number;
  pass: number;
  gain: string;
  duty: { blue: number; amber: number };
  sat: boolean;
  says: string | null; // the run's own state (why.run_state), once its detect arrived
  reason: string | null;
}

export interface SensorData {
  state: SensorState | null;
  reading: Reading | null; // the newest reading
  calStep: SensorTest | null; // the newest calibration step (progress)
  detect: Detect | null; // the newest detect, "confirm" included
  runs: RunRow[]; // the runs of the current (or last) sample test
  samples: Detect[]; // final answers, newest first
  cal: CalSummary | null;
  calPoints: Record<string, CalPoint>; // by calKey()
}

export function emptySensor(): SensorData {
  return { state: null, reading: null, calStep: null, detect: null, runs: [], samples: [], cal: null, calPoints: {} };
}

export const calKey = (led: string, gain: string, duty: number) => `${led}|${gain}|${duty}`;

export function isSensorType(t: string): boolean {
  return [MSG_SENSOR, MSG_READING, MSG_TEST, MSG_DETECT, MSG_CALPT, MSG_CAL].includes(t);
}

/** Apply one sensor message. Malformed messages leave the data unchanged. */
export function reduceSensor(s: SensorData, raw: BoatMessage): SensorData {
  const msg = sensorMessage(raw);
  if (!msg) return s;
  switch (msg.t) {
    case MSG_SENSOR:
      return { ...s, state: msg as SensorState };
    case MSG_READING:
      return { ...s, reading: msg as Reading };
    case MSG_TEST: {
      const test = msg as SensorTest;
      if (test.kind !== "sample") return { ...s, calStep: test };
      const row: RunRow = {
        testSeq: test.seq, run: test.run ?? 1, runs: test.runs ?? 1, pass: test.pass ?? 0,
        gain: test.gain, duty: test.duty, sat: test.sat, says: null, reason: null,
      };
      const runs = row.run === 1 ? [row] : [...s.runs.filter((r) => r.testSeq !== row.testSeq), row].slice(-MAX_RUNS);
      return { ...s, runs };
    }
    case MSG_DETECT: {
      const d = msg as Detect;
      const why = d.why ?? {};
      const runs = s.runs.map((r) => r.testSeq !== d.test_seq ? r : {
        ...r,
        says: typeof why.run_state === "string" ? why.run_state : d.state,
        reason: typeof why.run_reason === "string" ? why.run_reason : typeof why.reason === "string" ? why.reason : null,
      });
      let samples = s.samples;
      if (d.state !== "confirm") {
        // The same result can come twice (live, then in a status replay).
        samples = [d, ...samples.filter((x) => x.test_seq !== d.test_seq || x.ms !== d.ms)].slice(0, MAX_SAMPLES);
      }
      return { ...s, detect: d, runs, samples };
    }
    case MSG_CALPT: {
      const pt = msg as CalPoint;
      return { ...s, calPoints: { ...s.calPoints, [calKey(pt.led, pt.gain, pt.duty)]: pt } };
    }
    case MSG_CAL:
      return { ...s, cal: msg as CalSummary };
    default:
      return s;
  }
}

/** The calibration's progress while it runs: [percent, step, steps], or null. */
export function calProgress(s: SensorData): [number, number, number] | null {
  if (!s.state?.calibrating) return null;
  const st = s.calStep;
  return st ? [st.pct ?? 0, st.step ?? 0, st.steps ?? 0] : [0, 0, 0];
}
