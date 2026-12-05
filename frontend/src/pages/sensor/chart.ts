// The 10 AS7341 channels of the newest reading: raw counts as a share of full scale.
// Bars coloured by wavelength; saturation is the boat's flag (outline + SAT), never worked out here.

import { CHANNELS, type Reading } from "../../api/protocol";
import { h, s, setClass } from "../../ui/dom";

// Roughly the colour of each filter's light; CLEAR and NIR are not visible colours.
const COLOURS = ["#8a5cf6", "#5b6cf0", "#3d9be9", "#2fbf8f", "#9ccc3c", "#e6b33a", "#ef7d3c", "#e0533d", "#b8c0c8", "#9a5b4f"];

const W = 800, H = 250;
const LEFT = 46, RIGHT = 10, TOP = 16, BOTTOM = 52;
const PLOT_W = W - LEFT - RIGHT, PLOT_H = H - TOP - BOTTOM;
const BAND = PLOT_W / CHANNELS.length;

export class ChannelChart {
  readonly el: HTMLElement;
  private svg: SVGSVGElement;
  private bars: SVGRectElement[] = [];
  private sat: SVGTextElement[] = [];
  private counts: SVGTextElement[] = [];
  private tips: SVGTitleElement[] = [];
  private empty: SVGTextElement;
  private table: HTMLElement;
  private tbody = h("tbody");
  private showTable = false;
  private last: Reading | null = null;

  constructor() {
    const grid: SVGElement[] = [];
    for (const pct of [0, 25, 50, 75, 100]) {
      const y = TOP + PLOT_H * (1 - pct / 100);
      grid.push(s("line", { x1: LEFT, x2: W - RIGHT, y1: y, y2: y, class: pct ? "grid" : "axis" }));
      grid.push(s("text", { x: LEFT - 6, y: y + 4, "text-anchor": "end", class: "tick" }, `${pct} %`));
    }
    const bands = CHANNELS.map((c, i) => {
      const cx = LEFT + BAND * (i + 0.5);
      const bar = s("rect", { x: cx - BAND * 0.27, width: BAND * 0.54, y: TOP + PLOT_H, height: 0, fill: COLOURS[i], class: "bar" });
      const sat = s("text", { x: cx, y: TOP + PLOT_H, "text-anchor": "middle", class: "sat" }, "SAT");
      const count = s("text", { x: cx, y: H - 6, "text-anchor": "middle", class: "count" }, "");
      const tip = s("title", {}, "");
      this.bars.push(bar);
      this.sat.push(sat);
      this.counts.push(count);
      this.tips.push(tip);
      // Hover target: the whole band, bigger than the bar.
      return s("g", { class: "band" },
        s("rect", { x: cx - BAND / 2, width: BAND, y: TOP, height: PLOT_H + BOTTOM, class: "hit" }, tip),
        bar, sat,
        s("text", { x: cx, y: TOP + PLOT_H + 16, "text-anchor": "middle", class: "name" }, c.name),
        s("text", { x: cx, y: TOP + PLOT_H + 30, "text-anchor": "middle", class: "nm" }, c.nm ? String(c.nm) : ""),
        count);
    });
    this.empty = s("text", { x: W / 2, y: TOP + PLOT_H / 2, "text-anchor": "middle", class: "empty" }, "no reading yet");
    this.svg = s("svg", { class: "channels", viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "AS7341 channels, share of full scale" },
      ...grid, ...bands, this.empty);
    this.table = h("div", { class: "listview", hidden: true },
      h("table", {}, h("thead", {}, h("tr", {}, ...["Channel", "nm", "Count", "% of full scale", "Saturated"].map((t) => h("th", {}, t)))), this.tbody));
    this.el = h("div", { class: "chart" }, this.svg, this.table);
  }

  toggleTable(): boolean {
    this.showTable = !this.showTable;
    this.svg.style.display = this.showTable ? "none" : "";
    this.table.hidden = !this.showTable;
    this.update(this.last, false, true);
    return this.showTable;
  }

  update(r: Reading | null, stale: boolean, force = false): void {
    setClass(this.el, "stale", stale);
    if (r === this.last && !force) return;
    this.last = r;
    this.empty.style.display = r ? "none" : "";
    CHANNELS.forEach((c, i) => {
      const count = r ? r.ch[i] : 0;
      const share = r && r.fs > 0 ? Math.min(1, count / r.fs) : 0;
      const hgt = PLOT_H * share;
      const isSat = !!r && r.sat[i] === 1;
      this.bars[i].setAttribute("y", String(TOP + PLOT_H - hgt));
      this.bars[i].setAttribute("height", String(hgt));
      setClass(this.bars[i], "saturated", isSat);
      this.sat[i].setAttribute("y", String(TOP + PLOT_H - hgt - 5));
      this.sat[i].style.display = isSat ? "" : "none";
      this.counts[i].textContent = r ? String(count) : "";
      this.tips[i].textContent = r ? `${c.name}${c.nm ? ` (${c.nm} nm)` : ""}: ${count} counts, ${Math.round(share * 100)} % of full scale${isSat ? ", saturated" : ""}` : c.name;
    });
    if (this.showTable) {
      this.tbody.replaceChildren(...CHANNELS.map((c, i) => h("tr", {},
        h("td", {}, c.name), h("td", { class: "mono" }, c.nm ?? "–"),
        h("td", { class: "mono" }, r ? r.ch[i] : "--"),
        h("td", { class: "mono" }, r && r.fs ? `${Math.round((100 * r.ch[i]) / r.fs)} %` : "--"),
        h("td", {}, r ? (r.sat[i] ? "yes" : "no") : "--"))));
    }
  }
}
