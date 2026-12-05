import { describe, expect, it } from "vitest";
import type { BoatRunInfo } from "../../api/protocol";
import type { RunMeta } from "../../api/runs";
import { boatRunStatus, endText, fmtBytes, incompleteReason, runLine, runTitle } from "./model";

const RUN: BoatRunInfo = { id: "r1", ms: 1_000, end_ms: 61_000, lines: 80, len: 9000, crc: "aaaa0001", done: true };

function meta(fields: Partial<RunMeta> = {}): RunMeta {
  return {
    id: "r1", source: "boat", complete: true, saved_ms: 0, chunks: [45, 45], len: 9000, crc: "aaaa0001", crc_ok: true, boat: null,
    lines: 80, bad_lines: 0, closed: true, route: "rt", start_ms: 1_000, end_ms: 61_000, duration_s: 60, distance_m: 300,
    samples: 2, by_state: { clear: 2 }, battery: [97, 96], end_why: "mission_done", ...fields,
  };
}

describe("boat run status", () => {
  it("is recording, downloading, saved, resume or new", () => {
    expect(boatRunStatus({ ...RUN, done: false }, [], null).kind).toBe("recording");
    expect(boatRunStatus(RUN, [], { run: "r1", state: "sending", got: 5, total: 45, why: null })).toEqual({ kind: "downloading", got: 5, total: 45 });
    expect(boatRunStatus(RUN, [meta()], null).kind).toBe("saved");
    expect(boatRunStatus(RUN, [meta({ complete: false, chunks: [20, 45] })], null)).toEqual({ kind: "resume", got: 20, total: 45 });
    expect(boatRunStatus(RUN, [], null).kind).toBe("new");
  });

  it("is not saved when the stored copy has another checksum", () => {
    expect(boatRunStatus(RUN, [meta({ crc: "bbbb0002" })], null).kind).toBe("new");
  });

  it("ignores a finished download of another run", () => {
    expect(boatRunStatus(RUN, [], { run: "r2", state: "sending", got: 1, total: 4, why: null }).kind).toBe("new");
    expect(boatRunStatus(RUN, [], { run: "r1", state: "incomplete", got: 1, total: 4, why: "link lost" }).kind).toBe("new");
  });
});

describe("run texts", () => {
  it("describe a run in the list", () => {
    expect(runLine(meta())).toBe("1 min · 2 samples");
    expect(runLine(meta({ source: "sd", samples: 1, duration_s: 30 }))).toBe("30 s · 1 sample · SD");
    expect(runLine(meta({ complete: false, chunks: [12, null] }))).toBe("12 / ? chunks");
  });

  it("say why a run is incomplete", () => {
    expect(incompleteReason(meta())).toBeNull();
    expect(incompleteReason(meta({ complete: false }))).toMatch(/resume/);
    expect(incompleteReason(meta({ source: "sd", complete: false, closed: false }))).toMatch(/close record/);
  });

  it("name how a run ended", () => {
    expect(endText("estop")).toBe("Stopped by E-stop");
    expect(endText(null)).toBe("no end recorded");
  });

  it("format sizes and times", () => {
    expect(fmtBytes(512)).toBe("512 B");
    expect(fmtBytes(9000)).toBe("8.8 kB");
    expect(runTitle(null)).toBe("unknown time");
    expect(runTitle(new Date(2026, 11, 5, 14, 2).getTime())).toBe("5 Dec 14:02");
  });
});
