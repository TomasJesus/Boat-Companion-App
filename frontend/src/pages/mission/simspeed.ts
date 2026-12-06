// Simulator only: how fast simulated time runs (×1 … ×50), and GPS fix / SD card on or off,
// to try the boat's refusals (no_fix, no_sd) and its reactions without hardware.

import { api } from "../../api/connection";
import type { AppState, Store } from "../../state/store";
import { h, setClass, setText } from "../../ui/dom";
import { help } from "../../ui/help";

const FACTORS = [1, 2, 5, 10, 20, 50];

export class SimSpeed {
  readonly el: HTMLElement;
  private buttons: HTMLButtonElement[];
  private gpsBtn = h("button", { type: "button", class: "btn small", onclick: () => void this.setBoat({ gps: !this.store.state.simGps }) }, "GPS fix");
  private sdBtn = h("button", { type: "button", class: "btn small", onclick: () => void this.setBoat({ sd: !this.store.state.simSd }) }, "SD card");
  private msg = h("div", { class: "msg-line bad" });

  constructor(private store: Store) {
    this.buttons = FACTORS.map((f) => h("button", { type: "button", class: "btn small", onclick: () => void this.set(f) }, `×${f}`));
    this.el = h("fieldset", { class: "group", hidden: true },
      h("legend", {}, "Simulator", help("Only with the simulated boat. Speed: simulated time runs this many times faster (the boat, its speed and the battery drain too). GPS fix / SD card: pressed = working; switch one off to see how the boat refuses or reacts.")),
      h("div", { class: "seg" }, ...this.buttons),
      h("div", { class: "seg" }, this.gpsBtn, this.sdBtn),
      this.msg);
  }

  render(state: AppState): void {
    this.el.hidden = state.simTimeFactor === null;
    this.buttons.forEach((b, i) => setClass(b, "pressed", FACTORS[i] === state.simTimeFactor));
    setClass(this.gpsBtn, "pressed", state.simGps === true);
    setClass(this.sdBtn, "pressed", state.simSd === true);
    this.gpsBtn.hidden = state.simGps === null;
    this.sdBtn.hidden = state.simSd === null;
  }

  private async set(factor: number): Promise<void> {
    try {
      const r = await api.simSpeed(factor);
      setText(this.msg, "");
      this.store.set({ ...this.store.state, simTimeFactor: r.time_factor });
    } catch (e) {
      setText(this.msg, "Not changed: " + (e as Error).message);
    }
  }

  private async setBoat(set: { gps?: boolean; sd?: boolean }): Promise<void> {
    try {
      const r = await api.simBoat(set);
      setText(this.msg, "");
      this.store.set({ ...this.store.state, simGps: r.gps, simSd: r.sd });
    } catch (e) {
      setText(this.msg, "Not changed: " + (e as Error).message);
    }
  }
}
