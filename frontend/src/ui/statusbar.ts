// The status bar at the bottom: link, route on the boat, message counts, log file, protocol,
// clock. With the simulator it also has a button to take the boat out of range (for testing
// how the app shows a lost link).

import { api } from "../api/connection";
import type { AppState, Store } from "../state/store";
import { h, setClass, setText } from "./dom";

export class StatusBar {
  readonly el: HTMLElement;
  private linkDot = h("span", { class: "dot" });
  private linkText = h("span");
  private route = h("span");
  private counts = h("span");
  private log = h("span");
  private proto = h("span");
  private clock = h("span");
  private rangeButton: HTMLButtonElement;
  private rangePane: HTMLElement;
  private state: AppState;

  constructor(private store: Store) {
    this.state = store.state;
    this.rangeButton = h("button", { class: "mini", type: "button", onclick: () => this.toggleRange() }, "");
    this.rangePane = h("div", { class: "pane", hidden: true }, "SIM", this.rangeButton);
    this.el = h("footer", { class: "statusbar" },
      h("div", { class: "pane grow" }, this.linkDot, this.linkText),
      h("div", { class: "pane" }, this.route),
      this.rangePane,
      h("div", { class: "pane" }, this.counts),
      h("div", { class: "pane" }, this.log),
      h("div", { class: "pane" }, this.proto),
      h("div", { class: "pane" }, this.clock));
    store.subscribe((state) => {
      this.state = state;
      this.render(Date.now());
    });
  }

  render(now: number): void {
    const st = this.state;
    const appOk = st.socket === "open";
    setClass(this.linkDot, "ok", appOk && st.linkConnected);
    setClass(this.linkDot, "warn", !appOk || !st.linkConnected);
    let text: string;
    if (st.socket === "connecting") text = "Connecting to the app's backend…";
    else if (!appOk) text = "No connection to the app's backend (is it running?) – retrying";
    else text = `${st.linkConnected ? "Connected" : "Not connected"}: ${st.linkText || st.linkKind || "?"}`;
    setText(this.linkText, text);
    setText(this.route, "On boat: " + (st.tel?.route ?? "no route"));
    setText(this.counts, `RX ${st.rx} · TX ${st.tx}` + (st.bad ? ` · BAD ${st.bad}` : ""));
    setText(this.log, "Log: " + (st.logFile ? st.logFile.split(/[\\/]/).pop() : "none"));
    setText(this.proto, "proto " + (st.proto ?? "?"));
    setText(this.clock, new Date(now).toLocaleTimeString([], { hour12: false }));

    this.rangePane.hidden = st.simInRange === null;
    setText(this.rangeButton, st.simInRange ? "Take out of range" : "Bring back in range");
  }

  private async toggleRange(): Promise<void> {
    const want = !this.state.simInRange;
    try {
      const r = await api.simRange(want);
      this.store.set({ ...this.store.state, simInRange: r.in_range });
    } catch (e) {
      console.warn("sim range", e);
    }
  }
}
