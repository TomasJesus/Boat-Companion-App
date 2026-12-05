import { describe, expect, it } from "vitest";
import { parseCoords } from "./coords";

describe("parseCoords", () => {
  it.each([
    ["54.911, 9.785", [54.911, 9.785]],
    ["54.911 9.785", [54.911, 9.785]],
    [" -33.86;151.2 ", [-33.86, 151.2]],
    ["N54.911 E9.785", [54.911, 9.785]],
    ["54.5 S, 9.5 W", [-54.5, -9.5]],
    ["E9.785 N54.911", [54.911, 9.785]],
    [`54°54'36"N 9°47'06"E`, [54.91, 9 + 47 / 60 + 6 / 3600]],
    ["54° 30' N, 9° 15' E", [54.5, 9.25]],
  ])("reads %s", (text, expected) => {
    const p = parseCoords(text)!;
    expect(p[0]).toBeCloseTo(expected[0], 6);
    expect(p[1]).toBeCloseTo(expected[1], 6);
  });

  it.each(["Sønderborg", "54.9", "95, 10", "54, 200", "54 N 9 N", "54°61' N 9 E", ""])("rejects %s", (text) => {
    expect(parseCoords(text)).toBeNull();
  });
});
