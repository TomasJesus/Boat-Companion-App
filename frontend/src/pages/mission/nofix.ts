// "Arm without GPS fix (indoor test)" (PROTOCOL.md 5.3): a checkbox under an Arm button that
// appears only after the boat refused arm for "no_fix", and clears itself after arming, on
// disconnect and after 30 s. Ticked, the next Arm sends no_fix_ok.

import { noFixOption } from "../../state/rules";
import type { AppState } from "../../state/store";
import { h } from "../../ui/dom";
import { help } from "../../ui/help";

export class NoFixBox {
  private box = h("input", { type: "checkbox" }) as HTMLInputElement;
  readonly el: HTMLElement;
  private shownSince: number | null = null; // the refusal (or the tick) that shows the box

  constructor() {
    this.box.addEventListener("change", () => { if (this.box.checked) this.shownSince = Date.now(); });
    this.el = h("label", { class: "check nofix", hidden: true }, this.box, "Arm without GPS fix (indoor test)",
      help("The boat refused to arm because it has no GPS fix. Tick this to arm anyway, e.g. indoors. The geofence is checked as soon as a fix comes. Clears itself after arming and after 30 s."));
  }

  /** The fields for the arm command. */
  armArgs(): Record<string, unknown> | undefined {
    return !this.el.hidden && this.box.checked ? { no_fix_ok: true } : undefined;
  }

  /** The boat's answer to arm: show the box after "no_fix", forget it after arming. */
  answer(ok: boolean, why: string | undefined): void {
    if (ok) this.clear();
    else if (why === "no_fix") this.shownSince = Date.now();
  }

  render(state: AppState, now: number): void {
    const show = noFixOption(state, now, this.shownSince);
    if (!show && this.shownSince !== null) this.clear();
    this.el.hidden = !show;
  }

  private clear(): void {
    this.shownSince = null;
    this.box.checked = false;
    this.el.hidden = true;
  }
}
