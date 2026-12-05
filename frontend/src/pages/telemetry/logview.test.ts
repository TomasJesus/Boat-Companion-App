import { describe, expect, it } from "vitest";
import type { LogLine } from "../../state/store";
import { filterLines, type LogFilter } from "./logview";

const line = (kind: LogLine["kind"], text = "x"): LogLine => ({ pcMs: 0, kind, text });
const lines = [line("RX", '{"t":"tel","ms":1}'), line("RX", '{"t":"ack"}'), line("TX"), line("INFO"), line("BAD"), line("NOTE"), line("LABEL")];
const all: LogFilter[] = ["RX", "TX", "INFO", "WARN", "NOTE", "tel"];

describe("session log filter", () => {
  it("shows everything by default", () => {
    expect(filterLines(lines, new Set(all))).toHaveLength(lines.length);
  });

  it("can hide telemetry but keep other boat messages", () => {
    const shown = filterLines(lines, new Set(all.filter((f) => f !== "tel")));
    expect(shown.map((l) => l.text)).not.toContain('{"t":"tel","ms":1}');
    expect(shown.map((l) => l.text)).toContain('{"t":"ack"}');
  });

  it("groups unusable lines with warnings and labels with notes", () => {
    expect(filterLines(lines, new Set<LogFilter>(["WARN"])).map((l) => l.kind)).toEqual(["BAD"]);
    expect(filterLines(lines, new Set<LogFilter>(["NOTE"])).map((l) => l.kind)).toEqual(["NOTE", "LABEL"]);
  });

  it("keeps only the newest lines", () => {
    expect(filterLines(Array.from({ length: 10 }, (_, i) => line("TX", String(i))), new Set(all), 3).map((l) => l.text)).toEqual(["7", "8", "9"]);
  });
});
