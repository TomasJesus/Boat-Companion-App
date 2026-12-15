import { describe, expect, it } from "vitest";
import { barShare, countAt, fmtCount, niceCeil, scaleChoice, scaleTop } from "./scale";

describe("chart scale", () => {
  it("puts full scale / divisor at the top", () => {
    expect(scaleTop(scaleChoice("1"), 65535, [10])).toBe(65535);
    expect(scaleTop(scaleChoice("8"), 65535, [10])).toBe(8191);
    expect(scaleTop(scaleChoice("256"), 100, [10])).toBe(1); // never below 1
  });

  it("fits the largest bar with a round number, never above full scale", () => {
    expect(scaleTop(scaleChoice("fit"), 65535, [12, 340, 87])).toBe(500);
    expect(scaleTop(scaleChoice("fit"), 65535, [0, 0])).toBe(1);
    expect(scaleTop(scaleChoice("fit"), 1024, [1000])).toBe(1000);
    expect(scaleTop(scaleChoice("fit"), 1024, [1020])).toBe(1024);
  });

  it("unknown keys fall back to full scale", () => {
    expect(scaleChoice("nonsense").key).toBe("1");
  });

  it("clips bars above the top", () => {
    expect(barShare(50, 100, false)).toBe(0.5);
    expect(barShare(500, 100, false)).toBe(1);
    expect(barShare(-3, 100, false)).toBe(0);
  });

  it("log scale and its axis labels agree", () => {
    const share = barShare(99, 9999, true);
    expect(share).toBeCloseTo(0.5, 5);
    expect(countAt(share, 9999, true)).toBeCloseTo(99, 5);
    expect(countAt(0.5, 200, false)).toBe(100);
  });

  it("rounds up to 1, 2, 5 steps and formats counts compactly", () => {
    expect([niceCeil(0), niceCeil(3), niceCeil(20), niceCeil(21), niceCeil(501)]).toEqual([1, 5, 20, 50, 1000]);
    expect([fmtCount(950), fmtCount(1200), fmtCount(2000), fmtCount(65535)]).toEqual(["950", "1.2k", "2k", "66k"]);
  });
});
