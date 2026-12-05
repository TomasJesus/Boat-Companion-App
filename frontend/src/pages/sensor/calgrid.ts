// The stored calibration's grid as the boat reports it: one cell per gain × duty step and LED,
// coloured by the boat's status letter. The current settings are outlined.

import type { CalPoint, CalSummary, SensorState } from "../../api/protocol";
import { calKey } from "../../state/sensor";
import { h } from "../../ui/dom";

const STATUS: Record<string, string> = { o: "ok", s: "saturated", w: "weak", a: "ambient light", u: "unstable", "-": "not measured" };

export class CalGrid {
  readonly el = h("div", { class: "calgrids" });
  private key = "";

  update(cal: CalSummary | null, points: Record<string, CalPoint>, st: SensorState | null): void {
    const key = JSON.stringify([cal?.blue, cal?.amber, st?.gain, st?.duty, Object.keys(points).length]);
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
    for (const d of cal.duties) cells.push(h("span", { class: "head" }, String(d)));
    const duty = st?.duty[led];
    cal.gains.forEach((gain, gi) => {
      cells.push(h("span", { class: "rowhead" }, gain));
      const row = cal[led][gi] ?? "";
      cal.duties.forEach((d, di) => {
        const letter = row[di] ?? "-";
        // A duty between two steps uses both neighbours (the boat interpolates).
        const current = st?.gain === gain && duty !== undefined && Math.abs(d - duty) < 10;
        const pt = points[calKey(led, gain, d)];
        const title = `${led} · ${gain} · ${d} %: ${STATUS[letter] ?? letter}` + (pt?.min_pct !== undefined ? ` (threshold ${pt.min_pct} %)` : "");
        cells.push(h("span", { class: `cell c-${letter === "-" ? "none" : letter}${current ? " now" : ""}`, title }));
      });
    });
    return h("div", { class: "calgrid", style: `grid-template-columns: 40px repeat(${cal.duties.length}, 1fr)` }, ...cells);
  }
}
