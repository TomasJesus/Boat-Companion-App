// The Start confirmation: the app's only dialog (CLAUDE.md, Safety). It covers the Mission
// page only, never the top bar, so E-STOP stays reachable. It says what will happen and
// closes by itself when the boat can no longer start (disarmed, link lost, …).
// Cancel has the focus, so Enter never starts the boat by accident.

import { routeLength } from "../../route/model";
import { h } from "../../ui/dom";
import { fmtDistance } from "../../ui/format";
import type { StartDetails } from "./livepanel";

export class StartDialog {
  readonly el: HTMLElement;
  private details = h("dl");
  private cancelBtn: HTMLButtonElement;

  constructor(private onStart: () => void) {
    this.cancelBtn = h("button", { class: "btn", type: "button", onclick: () => this.close() }, "Cancel");
    const startBtn = h("button", { class: "btn go", type: "button", onclick: () => {
      this.close();
      this.onStart();
    } }, "START");
    const dialog = h("div", { class: "dialog", role: "dialog", "aria-modal": "true", "aria-labelledby": "start-title" },
      h("div", { class: "caption" }, h("h2", { id: "start-title" }, "Start mission?"),
        h("div", { class: "right" }, h("button", { class: "close-x", type: "button", "aria-label": "Close", onclick: () => this.close() }, "✕"))),
      h("div", { class: "content", style: "flex-direction: column" },
        this.details,
        h("p", { class: "note", style: "margin: 0" }, "The boat drives the route on its own, also out of Bluetooth range. DISARM or E-STOP stop it."),
        h("div", { class: "buttons" }, this.cancelBtn, startBtn)));
    this.el = h("div", { class: "dialog-layer", hidden: true }, dialog);
    this.el.addEventListener("keydown", (e) => {
      if (e.key === "Escape") this.close();
    });
  }

  get isOpen(): boolean {
    return !this.el.hidden;
  }

  open(d: StartDetails): void {
    const row = (k: string, v: string) => [h("dt", {}, k), h("dd", { class: "mono" }, v)];
    this.details.replaceChildren(
      ...row("Route", d.name),
      ...row("Waypoints", d.waypoints === null ? "unknown*" : String(d.waypoints)),
      ...row("Distance", d.points ? fmtDistance(routeLength(d.points)) : "unknown*"),
      ...row("Geofence", d.fence === null ? "unknown*" : `${d.fence} corners`),
      ...row("At the end", "stops at E, disarms"));
    if (d.points === null) {
      this.details.append(h("dd", { class: "note warn", style: "grid-column: 1 / -1" }, "* not uploaded by this app session: upload again to see it"));
    }
    this.el.hidden = false;
    this.cancelBtn.focus();
  }

  close(): void {
    this.el.hidden = true;
  }
}
