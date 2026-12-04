// The small "?" help button: explanations live here instead of on the screen (PLAN.md 4.9).
// Hover or keyboard focus shows the tip; a click pins it open (for touch screens); a click
// anywhere else closes it.

import { h } from "./dom";

let listening = false;

export function help(text: string, where: "" | "right" | "up" | "up right" = ""): HTMLSpanElement {
  if (!listening) {
    document.addEventListener("click", () => {
      for (const el of document.querySelectorAll(".help.open")) el.classList.remove("open");
    });
    listening = true;
  }
  const el = h("span", { class: `help ${where}`.trim(), tabindex: 0, role: "button", "aria-label": "Help: " + text },
    "?", h("span", { class: "tip", role: "tooltip" }, text));
  el.addEventListener("click", (event) => {
    event.stopPropagation();
    el.classList.toggle("open");
  });
  return el;
}
