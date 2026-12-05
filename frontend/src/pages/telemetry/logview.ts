// The session log as a table: newest at the bottom, filters by kind, follows new lines
// unless the user scrolled up to read. The log file on disk has everything.

import type { LogLine } from "../../state/store";
import { h, setText } from "../../ui/dom";

export type LogFilter = "RX" | "TX" | "INFO" | "WARN" | "NOTE" | "tel";
const FILTERS: { key: LogFilter; title: string }[] = [
  { key: "RX", title: "From the boat" },
  { key: "TX", title: "To the boat" },
  { key: "INFO", title: "Link and app events" },
  { key: "WARN", title: "Problems and unusable lines" },
  { key: "NOTE", title: "Your notes and sample labels" },
  { key: "tel", title: "Telemetry lines (about one per second)" },
];
const SHOWN = 500; // rows in the table; older ones are in the log file

/** Which lines pass the filters (pure, tested). */
export function filterLines(lines: LogLine[], on: Set<LogFilter>, max = SHOWN): LogLine[] {
  const kindOf = (l: LogLine): LogFilter => (l.kind === "BAD" ? "WARN" : l.kind === "LABEL" ? "NOTE" : l.kind);
  const out = lines.filter((l) => on.has(kindOf(l)) && (on.has("tel") || !(l.kind === "RX" && l.text.startsWith('{"t":"tel"'))));
  return out.slice(-max);
}

function stamp(ms: number): string {
  const d = new Date(ms);
  return d.toLocaleTimeString([], { hour12: false }) + "." + String(d.getMilliseconds()).padStart(3, "0");
}

export class LogView {
  readonly el: HTMLElement;
  readonly filters: HTMLElement;
  private body = h("tbody");
  private box: HTMLElement;
  private count = h("span", { class: "note" });
  private on = new Set<LogFilter>(FILTERS.map((f) => f.key));
  private lines: LogLine[] = [];
  private shownKey = "";

  constructor() {
    this.box = h("div", { class: "listview log-table" },
      h("table", {}, h("colgroup", {}, h("col", { style: "width: 96px" }), h("col", { style: "width: 52px" }), h("col")),
        h("thead", {}, h("tr", {}, h("th", {}, "Time"), h("th", {}, "Kind"), h("th", {}, "Message"))), this.body));
    this.filters = h("div", { class: "filters" }, this.count,
      ...FILTERS.map((f) => {
        const box = h("input", { type: "checkbox", checked: true, onchange: () => {
          if (box.checked) this.on.add(f.key);
          else this.on.delete(f.key);
          this.render(true);
        } });
        return h("label", { title: f.title }, box, f.key === "tel" ? "tel" : f.key);
      }));
    this.el = this.box;
  }

  update(lines: LogLine[]): void {
    this.lines = lines;
  }

  /** Rebuild the rows if anything changed. Called on the page tick and on filter changes. */
  render(force = false): void {
    const last = this.lines[this.lines.length - 1];
    const key = `${this.lines.length}|${last?.pcMs}|${last?.text.length}|${[...this.on].join()}`;
    if (!force && key === this.shownKey) return;
    this.shownKey = key;
    const follow = this.box.scrollTop + this.box.clientHeight >= this.box.scrollHeight - 30;
    const shown = filterLines(this.lines, this.on);
    this.body.replaceChildren(...shown.map((l) =>
      h("tr", {}, h("td", { class: "note" }, stamp(l.pcMs)), h("td", { class: `k-${l.kind}` }, l.kind), h("td", { class: "msg" }, l.text))));
    setText(this.count, `${shown.length} of ${this.lines.length}`);
    if (follow) this.box.scrollTop = this.box.scrollHeight;
  }
}
