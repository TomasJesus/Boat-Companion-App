// Bottom status bar: link, route on boat, message counts, log file, protocol, clock.
// With the simulator: a button to take the boat out of range.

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

  private simText = h("span");

  constructor(private store: Store) {
    this.state = store.state;
    this.rangeButton = h("button", { class: "mini", type: "button", onclick: () => this.toggleRange() }, "");
    this.rangePane = h("div", { class: "pane", hidden: true }, this.simText, this.rangeButton);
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
    let text: string;
    if (st.socket === "connecting") text = "Connecting to the app's backend…";
    else if (!appOk) text = "No connection to the app's backend (is it running?) – retrying";
    else text = `${st.linkConnected ? "Connected" : "Not connected"}: ${st.linkText || st.linkKind || "?"}`;
    // The session (PROTOCOL.md section 4): commands other than E-STOP wait for it.
    if (appOk && st.linkConnected && st.session.state === "starting") text += " · signing in…";
    if (appOk && st.linkConnected && st.session.state === "failed") text += ` · NOT SIGNED IN (${st.session.why ?? "no answer"})`;
    const linkOk = appOk && st.linkConnected && st.session.state !== "failed";
    setClass(this.linkDot, "ok", linkOk);
    setClass(this.linkDot, "warn", !linkOk);
    setText(this.linkText, text);
    setText(this.route, "On boat: " + (st.tel?.route ?? "no route"));
    setText(this.counts, `RX ${st.rx} · TX ${st.tx}` + (st.bad ? ` · BAD ${st.bad}` : ""));
    setText(this.log, "Log: " + (st.logFile ? st.logFile.split(/[\\/]/).pop() : "none"));
    setText(this.proto, "proto " + (st.proto ?? "?"));
    setText(this.clock, new Date(now).toLocaleTimeString([], { hour12: false }));

    this.rangePane.hidden = st.simInRange === null;
    setText(this.rangeButton, st.simInRange ? "Take out of range" : "Bring back in range");
    setText(this.simText, st.simTimeFactor && st.simTimeFactor !== 1 ? `SIM ×${st.simTimeFactor}` : "SIM");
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
