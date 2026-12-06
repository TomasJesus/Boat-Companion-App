// The sensor as the boat reports it (Sensor page, Live / Telemetry "latest sample").
// Pure reducer: sensor message in, new SensorData out. Nothing here judges sensor data.

import {
  MSG_CAL,
  MSG_CALPT,
  MSG_READING,
  MSG_SAMPLE,
  MSG_SENSOR,
  MSG_SRUN,
  sensorMessage,
  type BoatMessage,
  type CalPoint,
  type CalSummary,
  type Reading,
  type Sample,
  type SensorRun,
  type SensorState,
} from "../api/protocol";

export const MAX_SAMPLES = 50;
const MAX_RUNS = 12; // a test has at most 9 runs

export interface SensorData {
  state: SensorState | null;
  reading: Reading | null; // the newest reading
  runs: SensorRun[]; // the runs of the current (or last) test
  samples: Sample[]; // final answers, newest first
  cal: CalSummary | null;
  calPoints: Record<string, CalPoint>; // by calKey()
}

export function emptySensor(): SensorData {
  return { state: null, reading: null, runs: [], samples: [], cal: null, calPoints: {} };
}

export const calKey = (led: string, gain: number, pct: number) => `${led}|${gain}|${pct}`;

export function isSensorType(t: string): boolean {
  return [MSG_SENSOR, MSG_READING, MSG_SRUN, MSG_SAMPLE, MSG_CALPT, MSG_CAL].includes(t);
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
    case MSG_SRUN: {
      const run = msg as SensorRun;
      // Run 1 starts a new test; the same run can come twice (live, then in a status replay).
      const runs = run.run === 1 ? [run] : [...s.runs.filter((r) => r.run !== run.run), run].slice(-MAX_RUNS);
      return { ...s, runs };
    }
    case MSG_SAMPLE: {
      const smp = msg as Sample;
      const samples = [smp, ...s.samples.filter((x) => x.n !== smp.n || x.ms !== smp.ms)].slice(0, MAX_SAMPLES);
      return { ...s, samples };
    }
    case MSG_CALPT: {
      const pt = msg as CalPoint;
      return { ...s, calPoints: { ...s.calPoints, [calKey(pt.led, pt.gain, pt.pct)]: pt } };
    }
    case MSG_CAL:
      return { ...s, cal: msg as CalSummary };
    default:
      return s;
  }
}

/** The calibration's progress in percent while it runs, or null. */
export function calProgress(s: SensorData): number | null {
  return s.state?.calibrating ? s.state.cal_pct ?? 0 : null;
}

