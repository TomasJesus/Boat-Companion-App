import { describe, expect, it } from "vitest";
import type { BoatCfg } from "../api/protocol";
import { parseSetting, settingRows } from "./boatsettings";

const cfg: BoatCfg = {
  t: "b_cfg",
  set: { motor_pct: 50, smp_m: 10, wait_s: 10, max_speed: 3 },
  min: { motor_pct: 0, smp_m: 1, wait_s: 0 },
  max: { motor_pct: 100, smp_m: 500, wait_s: 3600 },
};

describe("boat settings", () => {
  it("shows the boat's settings in its order, with labels and units from the names", () => {
    const rows = settingRows(cfg);
    expect(rows.map((r) => [r.name, r.label, r.unit, r.value])).toEqual([
      ["motor_pct", "Motor power", "%", 50],
      ["smp_m", "Sample every", "m", 10],
      ["wait_s", "Wait", "s", 10], // unknown name: label from the name, unit from the suffix
      ["max_speed", "Max speed", "", 3], // unknown name: made readable, no unit
    ]);
    expect(rows[0]).toMatchObject({ min: 0, max: 100 });
    expect(settingRows(null)).toEqual([]);
  });

  it("sends only whole numbers in range", () => {
    const row = settingRows(cfg)[0];
    expect(parseSetting("40", row)).toBe(40);
    expect(parseSetting(" 0 ", row)).toBe(0);
    for (const bad of ["", "abc", "2.5", "101", "-1", "1e2"]) expect(parseSetting(bad, row)).toBeNull();
  });
});
