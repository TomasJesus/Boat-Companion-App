import { describe, expect, it } from "vitest";
import { scrollStep, wheelPixels, type ScrollState } from "./wheelzoom";

const fresh: ScrollState = { pending: 0, pausedUntil: 0 };

describe("wheel zoom", () => {
  it("turns every browser's wheel units into pixels", () => {
    expect(wheelPixels({ deltaY: 100, deltaMode: 0 })).toBe(100); // pixels
    expect(wheelPixels({ deltaY: 3, deltaMode: 1 })).toBe(99); // lines
    expect(wheelPixels({ deltaY: -1, deltaMode: 2 })).toBe(-800); // pages
  });

  it("zooms one level per mouse notch, however big the notch", () => {
    expect(scrollStep(fresh, 100, 1000)[0]).toBe(1); // out
    expect(scrollStep(fresh, -300, 1000)[0]).toBe(-1); // in, still one level
  });

  it("adds up small trackpad scrolls", () => {
    let [step, s] = scrollStep(fresh, 15, 0);
    expect(step).toBe(0);
    [step, s] = scrollStep(s, 15, 10);
    expect(step).toBe(0);
    [step] = scrollStep(s, 15, 20);
    expect(step).toBe(1);
  });

  it("does not step twice for one burst", () => {
    const [, s] = scrollStep(fresh, 100, 1000);
    expect(scrollStep(s, 100, 1050)[0]).toBe(0); // in the pause
    expect(scrollStep(s, 100, 1200)[0]).toBe(1); // the next notch
  });
});
