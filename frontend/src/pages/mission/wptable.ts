// The waypoint table under the map (Plan view): every point of the route with its numbers.
// Latitude / longitude can be typed in; distance and bearing are from the point before.

import type { LatLon } from "../../api/protocol";
import { insideFence } from "../../route/checks";
import { bearing, distance } from "../../route/geo";
import { edit, sequence, sequenceLabels, type Plan } from "../../route/model";
import { h, setText } from "../../ui/dom";
import { fmtCoord, fmtHeading } from "../../ui/format";
import { help } from "../../ui/help";
import type { Editor } from "./editor";

function parseCoord(text: string, limit: number): number | null {
  const v = Number(text.trim().replace(",", "."));
  return text.trim() !== "" && Number.isFinite(v) && Math.abs(v) <= limit ? v : null;
}

export class WaypointTable {
  readonly el: HTMLElement;
  private body = h("tbody");
  private count = h("span");
  private dirty = false;

  constructor(private editor: Editor) {
    const table = h("table", {},
      h("thead", {}, h("tr", {}, ...["#", "Latitude", "Longitude", "Dist", "Brg", "Fence", ""].map((t) => h("th", {}, t)))),
      this.body);
    this.el = h("section", { class: "panel lower" },
      h("div", { class: "caption" }, h("h2", {}, "Waypoints", help("Type a latitude / longitude (WGS84 decimal degrees) and press Enter. Dist and Brg are from the point before. ▲▼ change the order, ✕ deletes.")),
        h("div", { class: "right" }, this.count)),
      h("div", { class: "listview" }, table));
    // Never rebuild under the user's cursor: wait until the focus leaves the table.
    this.el.addEventListener("focusout", (e) => {
      if (this.dirty && !this.el.contains((e as FocusEvent).relatedTarget as Node | null)) this.render();
    });
    editor.onChange(() => this.render());
    this.render();
  }

  render(): void {
    if (this.el.contains(document.activeElement) && document.activeElement?.tagName === "INPUT") {
      this.dirty = true;
      return;
    }
    this.dirty = false;
    const plan = this.editor.plan;
    const seq = sequence(plan);
    const labels = sequenceLabels(plan);
    const inside = insideFence(plan);
    setText(this.count, `${plan.wp.length} WP`);

    const rows = seq.map((p, i) => {
      const label = labels[i];
      const wpIndex = label === "S" || label === "E" ? -1 : Number(label) - 1;
      const prev = i > 0 ? seq[i - 1] : null;
      const out = inside[i] === false;
      const badge = h("span", { class: `badge${label === "S" ? " start" : ""}${out ? " bad" : ""}` }, label);
      const tools = h("td", { class: "row-tools" });
      if (wpIndex >= 0) {
        const up = h("button", { type: "button", title: "Move up", onclick: () => this.editor.change(edit.swapWaypoints(plan, wpIndex, wpIndex - 1)) }, "▲");
        const down = h("button", { type: "button", title: "Move down", onclick: () => this.editor.change(edit.swapWaypoints(plan, wpIndex, wpIndex + 1)) }, "▼");
        up.disabled = wpIndex === 0;
        down.disabled = wpIndex === plan.wp.length - 1;
        tools.append(up, down);
      }
      tools.append(h("button", { type: "button", title: "Delete", onclick: () => this.editor.change(this.remove(plan, label, wpIndex)) }, "✕"));
      return h("tr", { class: out ? "bad" : "" },
        h("td", {}, badge),
        h("td", {}, this.cell(p, 0, (q) => this.move(plan, label, wpIndex, q))),
        h("td", {}, this.cell(p, 1, (q) => this.move(plan, label, wpIndex, q))),
        h("td", { class: "mono" }, prev ? `${Math.round(distance(prev, p))} m` : "–"),
        h("td", { class: "mono" }, prev ? `${fmtHeading(bearing(prev, p))}°` : "–"),
        h("td", { class: out ? "warn-text" : "note" }, inside[i] === null ? "–" : out ? "OUTSIDE" : "✓"),
        tools);
    });
    if (!rows.length) rows.push(h("tr", {}, h("td", { colspan: 7, class: "note" }, "No points yet: click the map.")));
    this.body.replaceChildren(...rows);
  }

  private cell(p: LatLon, axis: 0 | 1, commit: (q: LatLon) => void): HTMLInputElement {
    const input = h("input", { class: "cell-input", value: fmtCoord(p[axis]), "aria-label": axis === 0 ? "Latitude" : "Longitude" });
    const apply = () => {
      const v = parseCoord(input.value, axis === 0 ? 90 : 180);
      input.classList.toggle("invalid", v === null);
      if (v === null || v === p[axis]) return;
      const q: LatLon = axis === 0 ? [v, p[1]] : [p[0], v];
      commit(q);
    };
    input.addEventListener("change", apply);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") input.blur();
      if (e.key === "Escape") {
        input.value = fmtCoord(p[axis]);
        input.classList.remove("invalid");
        input.blur();
      }
    });
    return input;
  }

  private move(plan: Plan, label: string, wpIndex: number, q: LatLon): void {
    if (label === "S") this.editor.change(edit.setStart(plan, q));
    else if (label === "E") this.editor.change(edit.setEnd(plan, q));
    else this.editor.change(edit.moveWaypoint(plan, wpIndex, q));
  }

  private remove(plan: Plan, label: string, wpIndex: number): Plan {
    if (label === "S") return edit.setStart(plan, null);
    if (label === "E") return edit.setEnd(plan, null);
    return edit.deleteWaypoint(plan, wpIndex);
  }
}
