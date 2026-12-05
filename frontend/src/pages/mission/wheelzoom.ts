// Wheel and trackpad zoom, replacing Leaflet's (it rounds every 40 ms of a pinch up to a
// whole level, so one pinch often jumps two). Pinch zooms smoothly; a wheel notch = 1 level.

import type L from "leaflet";

const STEP_PX = 40; // scroll this far for one level (a mouse notch is 50–100 px)
const PAUSE_MS = 150; // after a step, ignore scrolling this long (no double steps)
const PINCH_LEVELS_PER_PX = 0.03; // pinch: ~33 px of gesture = 1 level
const ZOOM_SNAP = 0.25; // matches the map's zoomSnap (quarter levels keep tiles sharp)

/** deltaY in pixels, whatever unit the browser used. */
export function wheelPixels(e: Pick<WheelEvent, "deltaY" | "deltaMode">): number {
  return e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 800 : 1);
}

export interface ScrollState {
  pending: number; // px scrolled since the last step
  pausedUntil: number; // ms
}

/** One scroll event: the zoom step to take (-1 = in, +1 = out, 0 = none) and the new state. */
export function scrollStep(s: ScrollState, px: number, now: number): [number, ScrollState] {
  if (now < s.pausedUntil) return [0, s];
  const pending = s.pending + px;
  if (Math.abs(pending) < STEP_PX) return [0, { ...s, pending }];
  return [Math.sign(pending), { pending: 0, pausedUntil: now + PAUSE_MS }];
}

export function wheelZoom(map: L.Map): void {
  let state: ScrollState = { pending: 0, pausedUntil: 0 };
  let pinchZoom = 0; // unsnapped zoom during a pinch, so small moves add up
  let pinchAt = -1e9;
  // Animated like the +/- buttons (no blank flash: old tiles stay until new ones load).
  // Leaflet ignores a zoom asked for during an animation, so the target is applied at its end.
  let target: number | null = null;
  let around = map.getSize().divideBy(2); // where the zoom centres (the mouse)
  const zoomTo = (z: number) => {
    target = Math.max(map.getMinZoom(), Math.min(map.getMaxZoom(), z));
    map.setZoomAround(around, target);
  };
  map.on("zoomend", () => {
    if (target !== null && Math.abs(map.getZoom() - target) > 1e-6) map.setZoomAround(around, target);
    else target = null;
  });

  map.getContainer().addEventListener("wheel", (e) => {
    e.preventDefault(); // also stops the browser zooming the whole page on pinch
    const px = wheelPixels(e);
    around = map.mouseEventToContainerPoint(e);
    const current = target ?? map.getZoom();
    if (e.ctrlKey) {
      // Trackpad pinch (browsers send it as ctrl + wheel): follow the fingers.
      if (e.timeStamp - pinchAt > 200) pinchZoom = current; // a new pinch
      pinchAt = e.timeStamp;
      pinchZoom = Math.max(map.getMinZoom(), Math.min(map.getMaxZoom(), pinchZoom - px * PINCH_LEVELS_PER_PX));
      const z = Math.round(pinchZoom / ZOOM_SNAP) * ZOOM_SNAP;
      if (z !== current) zoomTo(z);
      return;
    }
    let step: number;
    [step, state] = scrollStep(state, px, e.timeStamp);
    if (step) zoomTo(Math.round(current) - step);
  }, { passive: false });
}
