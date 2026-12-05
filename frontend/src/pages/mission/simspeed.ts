// Simulator only: how fast simulated time runs (×1 … ×50), for quicker tests.

import { api } from "../../api/connection";
import type { AppState, Store } from "../../state/store";
import { h, setClass, setText } from "../../ui/dom";
import { help } from "../../ui/help";

const FACTORS = [1, 2, 5, 10, 20, 50];

export class SimSpeed {
  readonly el: HTMLElement;
  private buttons: HTMLButtonElement[];
  private msg = h("div", { class: "msg-line bad" });

  constructor(private store: Store) {
    this.buttons = FACTORS.map((f) => h("button", { type: "button", class: "btn small", onclick: () => void this.set(f) }, `×${f}`));
    this.el = h("fieldset", { class: "group", hidden: true },
      h("legend", {}, "Simulator speed", help("Simulated time runs this many times faster. Speed and the boat on the map move faster too; battery drains faster. Only with the simulated boat.")),
      h("div", { class: "seg" }, ...this.buttons),
      this.msg);
  }

  render(state: AppState): void {
    this.el.hidden = state.simTimeFactor === null;
    this.buttons.forEach((b, i) => setClass(b, "pressed", FACTORS[i] === state.simTimeFactor));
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
}
