// A drag handle between two panes. Double-click resets the size.

import { h } from "./dom";

export interface SplitterOptions {
  axis: "x" | "y"; // x: a vertical bar dragged sideways
  size: () => number; // the pane's size now, px
  resize: (px: number) => void;
  reset: () => void;
  sign?: () => 1 | -1; // -1 when the pane grows as the bar moves left / up
}

export function splitter(o: SplitterOptions): HTMLElement {
  const el = h("div", { class: `splitter ${o.axis}`, role: "separator", "aria-orientation": o.axis === "x" ? "vertical" : "horizontal", title: "Drag to resize, double-click to reset" });
  let from = 0;
  let start = 0;
  const pos = (e: PointerEvent) => (o.axis === "x" ? e.clientX : e.clientY);
  el.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    from = pos(e);
    start = o.size();
    document.body.classList.add(`resizing-${o.axis}`);
  });
  el.addEventListener("pointermove", (e) => {
    if (!el.hasPointerCapture(e.pointerId)) return;
    o.resize(start + (o.sign?.() ?? 1) * (pos(e) - from));
  });
  const end = () => document.body.classList.remove(`resizing-${o.axis}`);
  el.addEventListener("pointerup", end);
  el.addEventListener("lostpointercapture", end);
  el.addEventListener("dblclick", () => o.reset());
  return el;
}
