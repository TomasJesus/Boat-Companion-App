// The boat code's own settings (PROTOCOL.md 5.4), e.g. motor power or sample spacing. Drawn
// from what the boat reports (b_cfg), so a new setting needs no change here. The boat checks
// every value and may refuse it (shown inline); the box shows the boat's value, never ours.
// Also the motor test (PROTOCOL.md 5.5): one motor at a time while disarmed.

import type { Connection } from "../api/connection";
import { ARM_DISARMED, CMD_B_SET, CMD_M_TEST, whyText, type BoatCfg, type Motor } from "../api/protocol";
import type { AppState } from "../state/store";
import { h, setText } from "./dom";
import { help } from "./help";

export interface SettingRow {
  name: string;
  label: string;
  unit: string;
  value: number;
  min: number;
  max: number;
}

const LABELS: Record<string, string> = {
  motor_pct: "Motor power",
  turn_pct: "Turn power",
  smp_m: "Sample every",
};
const UNITS: [suffix: string, unit: string][] = [["_pct", "%"], ["_m", "m"], ["_s", "s"]];

/** The rows to show, in the boat's order. A name ends in its unit (_pct, _m, _s). */
export function settingRows(cfg: BoatCfg | null): SettingRow[] {
  if (!cfg) return [];
  return Object.entries(cfg.set)
    .filter(([, v]) => typeof v === "number")
    .map(([name, value]) => {
      const [suffix, unit] = UNITS.find(([s]) => name.endsWith(s)) ?? ["", ""];
      const plain = (suffix ? name.slice(0, -suffix.length) : name).replace(/_/g, " ");
      return {
        name, value, unit,
        label: LABELS[name] ?? plain.charAt(0).toUpperCase() + plain.slice(1),
        min: typeof cfg.min[name] === "number" ? cfg.min[name] : -2147483648,
        max: typeof cfg.max[name] === "number" ? cfg.max[name] : 2147483647,
      };
    });
}

/** A typed value to send: a whole number in range, or null (nothing is sent). */
export function parseSetting(text: string, row: SettingRow): number | null {
  if (!/^\s*-?\d+\s*$/.test(text)) return null;
  const v = Number(text);
  return v >= row.min && v <= row.max ? v : null;
}

export class BoatSettings {
  readonly el: HTMLFieldSetElement;
  private rows = h("div", { class: "settings" });
  private msg = h("div", { class: "msg-line" });
  private inputs = new Map<string, HTMLInputElement>();
  private key = "";
  private lastRows: SettingRow[] = [];
  private motorBtns: Record<Motor, HTMLButtonElement>;
  private motorRow: HTMLElement;

  constructor(private connection: Connection) {
    const motorBtn = (motor: Motor, text: string) =>
      h("button", { class: "btn small", type: "button", onclick: () => void this.motorTest(motor) }, text);
    this.motorBtns = { left: motorBtn("left", "Left"), right: motorBtn("right", "Right"), off: motorBtn("off", "Off") };
    this.motorRow = h("div", { class: "row setting" },
      h("label", {}, "Motor test", help("Runs one motor so you can check the wiring and its direction. Only while the boat is disarmed. The boat stops it after 20 s, when it is armed or E-stopped, and when the app disconnects. The pressed button is what the boat reports.")),
      h("span", { class: "spacer" }), this.motorBtns.left, this.motorBtns.right, this.motorBtns.off);
    this.el = h("fieldset", { class: "group", hidden: true },
      h("legend", {}, "Boat settings", help("Settings of the boat's own program, as the boat reports them. Type a value and press Enter: the boat checks it and may refuse it. They also work during a mission and are kept until the boat restarts.")),
      this.rows, this.motorRow, this.msg);
  }

  render(state: AppState): void {
    const rows = state.linkConnected ? settingRows(state.boatCfg) : [];
    this.lastRows = rows;
    const testable = state.linkConnected && state.tel?.arm === ARM_DISARMED;
    this.motorRow.hidden = !testable;
    for (const [motor, btn] of Object.entries(this.motorBtns)) {
      btn.classList.toggle("pressed", motor !== "off" && state.motorTest === motor);
    }
    this.el.hidden = rows.length === 0 && !testable;
    const key = rows.map((r) => `${r.name}:${r.min}:${r.max}`).join();
    if (key !== this.key) {
      this.key = key;
      this.build(rows);
    }
    for (const r of rows) {
      const input = this.inputs.get(r.name);
      if (input && document.activeElement !== input) input.value = String(r.value); // the boat's value
    }
  }

  private build(rows: SettingRow[]): void {
    this.inputs.clear();
    this.rows.replaceChildren(...rows.map((r) => {
      const input = h("input", { class: "input mono", type: "number", min: String(r.min), max: String(r.max), step: "1", value: String(r.value), title: `${r.min} … ${r.max}${r.unit ? " " + r.unit : ""}` });
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") void this.send(r, input);
        if (e.key === "Escape") input.blur();
      });
      input.addEventListener("blur", () => setTimeout(() => (input.value = String(this.current(r.name) ?? r.value)), 0));
      this.inputs.set(r.name, input);
      return h("div", { class: "row setting" }, h("label", {}, r.label), h("span", { class: "spacer" }), input, h("span", { class: "unit" }, r.unit));
    }));
  }

  private current(name: string): number | undefined {
    return this.lastRows.find((r) => r.name === name)?.value;
  }

  private async send(row: SettingRow, input: HTMLInputElement): Promise<void> {
    const value = parseSetting(input.value, row);
    if (value === null) {
      this.show(`${row.label}: a whole number from ${row.min} to ${row.max}`, true);
      return;
    }
    this.show("");
    const r = await this.connection.command(CMD_B_SET, { [row.name]: value });
    if (!r.ok) this.show(`${row.label} ${r.notSent ? "not sent" : "refused"}: ${whyText(r.why)}`, true);
    else this.show(`${row.label} set to ${value}${row.unit ? " " + row.unit : ""}`);
    input.blur();
  }

  private async motorTest(motor: Motor): Promise<void> {
    this.show("");
    const r = await this.connection.command(CMD_M_TEST, { motor });
    if (r.ok) return; // the pressed button follows the boat's m_test event
    const why = r.why === "unknown" ? "this boat has no motor test" : whyText(r.why);
    this.show(`Motor test ${r.notSent ? "not sent" : "refused"}: ${why}`, true);
  }

  private show(text: string, bad = false): void {
    setText(this.msg, text);
    this.msg.className = `msg-line ${bad ? "bad" : text ? "good" : ""}`.trim();
  }
}
