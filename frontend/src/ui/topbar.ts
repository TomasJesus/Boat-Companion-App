// Top bar: name, tabs, boat state chips, E-STOP. Outside the pages, so E-STOP is on every
// page and never covered by the Start dialog.

import type { Connection } from "../api/connection";
import { ARM_ARMED } from "../api/protocol";
import { estopLabel } from "../state/rules";
import { formatAge, isLive, telAge } from "../state/stale";
import type { AppState, Store } from "../state/store";
import { h, s, setClass, setText } from "./dom";
import { help } from "./help";

export interface PageInfo {
  id: string; // hash: #mission
  title: string;
  icon: string; // SVG path data, 24x24
}

export const PAGES: PageInfo[] = [
  { id: "mission", title: "MISSION", icon: "M4 19 L10 5 L14 13 L20 7 M4 19 h16" },
  { id: "telemetry", title: "TELEMETRY", icon: "M3 12 h4 l3 -7 l4 14 l3 -7 h4" },
  { id: "sensor", title: "SENSOR", icon: "M9 3 h6 M10 3 v6 l-5 10 h14 l-5 -10 v-6" },
  { id: "runs", title: "RUNS", icon: "M5 4 h14 v16 h-14 z M8 9 h8 M8 13 h8 M8 17 h5" },
];

function icon(path: string): SVGSVGElement {
  return s("svg", { viewBox: "0 0 24 24", "aria-hidden": "true" }, s("path", { d: path }));
}

interface Chip {
  el: HTMLElement;
  value: HTMLElement;
}

function chip(label: string, extra = ""): Chip {
  const value = h("span", { class: "chip-value" }, "--");
  const el = h("div", { class: `chip ${extra}`.trim() }, h("span", { class: "chip-label" }, label), value);
  return { el, value };
}

export class TopBar {
  readonly el: HTMLElement;
  private tabs = new Map<string, HTMLAnchorElement>();
  private simBadge: HTMLElement;
  private link = chip("LINK");
  private arm = chip("ARM");
  private mode = chip("MODE");
  private batt = chip("BATT", "batt");
  private estopFrame: HTMLElement;
  private estopButton: HTMLButtonElement;
  private estopTitle: HTMLElement;
  private estopSub: HTMLElement;
  private state: AppState;

  constructor(store: Store, private connection: Connection) {
    this.state = store.state;
    this.simBadge = h("span", { class: "sim-badge", hidden: true }, "SIMULATED BOAT");
    const tabs = h("nav", { class: "tabs" });
    for (const page of PAGES) {
      const a = h("a", { class: "tab", href: "#" + page.id }, icon(page.icon), page.title);
      this.tabs.set(page.id, a);
      tabs.append(a);
    }

    this.estopTitle = h("span", { class: "estop-title" }, "E-STOP");
    this.estopSub = h("span", { class: "estop-sub" });
    this.estopButton = h("button", { class: "estop", type: "button", onclick: () => this.pressEstop() },
      icon("M12 3 L22 20 H2 Z M12 9 v5 M12 16.5 v1"),
      h("span", {}, this.estopTitle, this.estopSub));
    this.estopFrame = h("div", { class: "estop-frame" }, this.estopButton);

    this.el = h("header", { class: "topbar" },
      h("div", { class: "brand" }, h("span", { class: "brand-name" }, "BOAT COMPANION"), this.simBadge),
      tabs,
      h("div", { class: "spacer" }),
      h("div", { class: "chips" }, this.link.el, this.arm.el, this.mode.el, this.batt.el,
        help("Shown as the boat reports it. Greyed out when no data came for 3 s; LINK then shows how old the data is.")),
      this.estopFrame);

    store.subscribe((state) => {
      this.state = state;
      this.render(Date.now());
    });
  }

  setPage(id: string): void {
    for (const [pageId, a] of this.tabs) setClass(a, "active", pageId === id);
  }

  /** Called on every state change and by the 0.5 s clock (ages change without messages). */
  render(now: number): void {
    const state = this.state;
    this.simBadge.hidden = state.linkKind !== "sim";
    setText(this.simBadge, state.demo ? "SIMULATED BOAT · ONLINE DEMO" : "SIMULATED BOAT");
    this.simBadge.title = state.demo ? "Online demo: one simulated boat, shared by everyone who has this page open. Saved routes and runs are wiped when the server restarts." : "";
    const live = isLive(state, now);
    const age = telAge(state, now);
    const tel = state.tel;

    // LINK: OK while fresh data arrives, otherwise how old the last data is.
    let linkText: string;
    if (state.socket !== "open") linkText = "APP OFFLINE";
    else if (live) linkText = "OK";
    else if (age !== null) linkText = formatAge(age).toUpperCase() + " AGO";
    else linkText = state.linkConnected ? "NO DATA" : "NO BOAT";
    setText(this.link.value, linkText);
    setClass(this.link.el, "ok", live);
    setClass(this.link.el, "warn", !live);

    const armed = tel?.arm === ARM_ARMED;
    setText(this.arm.value, tel ? tel.arm.toUpperCase() : "--");
    setClass(this.arm.el, "armed", armed);
    setText(this.mode.value, tel ? tel.mode.toUpperCase() : "--");
    setText(this.batt.value, typeof tel?.bat === "number" ? `${Math.round(tel.bat)} %` : "--");
    for (const c of [this.arm, this.mode, this.batt]) setClass(c.el, "stale", !live);

    const label = estopLabel(state.estop, state.socket === "open", state.linkConnected, now);
    setText(this.estopTitle, label.title);
    setText(this.estopSub, label.sub);
    for (const look of ["sending", "unreachable", "confirmed", "stopped", "nolink"]) setClass(this.estopButton, look, label.look === look);
    setClass(this.estopFrame, "stopped", label.look === "stopped");
    this.estopButton.title = "Stops the boat. One click, no confirmation; the app re-sends it until the boat confirms.";
  }

  private pressEstop(): void {
    // No dialog: one click. If the app has no backend, the label already says it can't send.
    this.connection.estop();
  }
}
