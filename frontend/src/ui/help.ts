// The "?" button. Hover or focus shows its tip, a click pins it, a click elsewhere closes it.
// The tip floats in one layer on <body>, so it is never covered or clipped.

import { h } from "./dom";

let layer: HTMLElement | null = null;
let pinned: HTMLElement | null = null;

function tipLayer(): HTMLElement {
  if (!layer) {
    layer = h("div", { class: "tip-float", role: "tooltip", hidden: true });
    document.body.append(layer);
    document.addEventListener("click", () => unpin());
    window.addEventListener("resize", () => unpin());
  }
  return layer;
}

function show(anchor: HTMLElement, text: string): void {
  const tip = tipLayer();
  tip.textContent = text;
  tip.hidden = false;
  // Below the "?", or above it when there is no room; always inside the window.
  const r = anchor.getBoundingClientRect();
  const left = Math.max(4, Math.min(r.left - 8, window.innerWidth - tip.offsetWidth - 4));
  let top = r.bottom + 6;
  if (top + tip.offsetHeight > window.innerHeight - 4) top = Math.max(4, r.top - 6 - tip.offsetHeight);
  tip.style.left = `${left}px`;
  tip.style.top = `${top}px`;
}

function hide(anchor: HTMLElement): void {
  if (pinned !== anchor && layer) layer.hidden = true;
}

function unpin(): void {
  pinned?.classList.remove("open");
  pinned = null;
  if (layer) layer.hidden = true;
}

export function help(text: string): HTMLSpanElement {
  const el = h("span", { class: "help", tabindex: 0, role: "button", "aria-label": "Help: " + text }, "?");
  el.addEventListener("mouseenter", () => show(el, text));
  el.addEventListener("mouseleave", () => hide(el));
  el.addEventListener("focus", () => show(el, text));
  el.addEventListener("blur", () => hide(el));
  el.addEventListener("click", (event) => {
    event.stopPropagation();
    const wasPinned = pinned === el;
    unpin();
    if (!wasPinned) {
      pinned = el;
      el.classList.add("open");
      show(el, text);
    }
  });
  return el;
}

/** The tip currently shown, if any (for tests). */
export function shownTip(): string | null {
  return layer && !layer.hidden ? layer.textContent : null;
}
