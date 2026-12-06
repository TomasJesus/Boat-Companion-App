// The stored calibration's grid as the boat reports it: one cell per gain × LED power and LED,
// coloured by the boat's status letter. The current settings (gain, test power) are outlined.

import { GAINS, POWERS, type CalPoint, type CalSummary, type SensorState } from "../../api/protocol";
import { calKey } from "../../state/sensor";
import { h } from "../../ui/dom";

const STATUS: Record<string, string> = { o: "ok", s: "saturated", w: "weak", a: "ambient light", u: "unstable", "-": "not measured" };

export class CalGrid {
  readonly el = h("div", { class: "calgrids" });
  private key = "";

  update(cal: CalSummary | null, points: Record<string, CalPoint>, st: SensorState | null): void {
    const key = JSON.stringify([cal?.blue, cal?.amber, st?.gain, st?.pct, Object.keys(points).length]);
    if (key === this.key) return;
    this.key = key;
    if (!cal) {
      this.el.replaceChildren(h("span", { class: "note" }, "No calibration reported."));
      return;
    }
    this.el.replaceChildren(
      ...(["blue", "amber"] as const).map((led) => this.grid(led, cal, points, st)),
      h("div", { class: "cal-legend" }, ...Object.entries(STATUS).map(([k, v]) => h("span", {}, h("i", { class: `cell c-${k === "-" ? "none" : k}` }), v))));
  }

  private grid(led: "blue" | "amber", cal: CalSummary, points: Record<string, CalPoint>, st: SensorState | null): HTMLElement {
    const cells: HTMLElement[] = [h("span", { class: "corner" }, led.toUpperCase())];
    for (const p of POWERS) cells.push(h("span", { class: "head" }, String(p)));
    GAINS.forEach((gain, gi) => {
      cells.push(h("span", { class: "rowhead" }, gain));
      const row = cal[led][gi] ?? "";
      POWERS.forEach((p, pi) => {
        const letter = row[pi] ?? "-";
        // A power between two steps uses both neighbours (the boat interpolates).
        const current = st?.gain === gi && Math.abs(p - st.pct) < 10;
        const pt = points[calKey(led, gi, p)];
        const title = `${led} · ${gain} · ${p} %: ${STATUS[letter] ?? letter}` + (typeof pt?.min === "number" ? ` (threshold ${pt.min} %)` : "");
        cells.push(h("span", { class: `cell c-${letter === "-" ? "none" : letter}${current ? " now" : ""}`, title }));
      });
    });
    return h("div", { class: "calgrid", style: `grid-template-columns: 40px repeat(${POWERS.length}, 1fr)` }, ...cells);
  }
}
